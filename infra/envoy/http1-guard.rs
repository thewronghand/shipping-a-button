// A dependency-free Proxy-Wasm ABI 0.2.1 network filter, before the HTTP codec.
// HTTP filters cannot inspect the original version: Envoy maps every version
// except 1.1 to 1.0. Stream bytes through so HCM's five-second timer still runs.
use std::cell::RefCell;
use std::collections::HashMap;

#[link(wasm_import_module = "env")]
extern "C" {
    fn proxy_get_buffer_bytes(kind: u32, start: usize, max: usize, data: *mut *mut u8, size: *mut usize) -> u32;
    fn proxy_set_buffer_bytes(kind: u32, start: usize, size: usize, data: *const u8, length: usize) -> u32;
    fn proxy_close_stream(kind: u32) -> u32;
}

#[derive(Default)]
struct Head {
    bytes: usize,
    tail: [u8; 12],
    used: usize,
    line_bytes: usize,
    first_line_done: bool,
    complete: bool,
    failed: bool,
}

impl Head {
    fn reject(&mut self, bytes: &[u8]) -> bool {
        for &byte in bytes {
            if self.complete { break; }
            self.bytes += 1;
            if self.bytes > 8192 { return true; }
            self.tail.copy_within(1.., 0);
            self.tail[11] = byte;
            self.used = (self.used + 1).min(12);
            if byte == b'\n' {
                let mut line = &self.tail[12 - self.used..11];
                if line.last() == Some(&b'\r') { line = &line[..line.len() - 1]; }
                if !self.first_line_done && line.len() >= 9 {
                    let version = &line[line.len() - 9..];
                    if &version[..6] == b" HTTP/" && version[6].is_ascii_digit()
                        && version[7] == b'.' && version[8].is_ascii_digit()
                        && !(version[6] == b'1' && (version[8] == b'0' || version[8] == b'1')) {
                        return true;
                    }
                }
                self.complete = self.line_bytes == 0 || (self.line_bytes == 1 && self.tail[10] == b'\r');
                if !self.first_line_done && self.complete { return true; }
                self.first_line_done = true;
                self.line_bytes = 0;
            } else {
                self.line_bytes += 1;
            }
        }
        false
    }
}

thread_local! {
    static HEADS: RefCell<HashMap<u32, Head>> = RefCell::new(HashMap::new());
}

// The host copies get_buffer_bytes results into guest-owned memory via malloc.
// Allocate exact-sized boxes and free each result after the callback reads it.
#[no_mangle]
pub extern "C" fn malloc(size: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; size].into_boxed_slice()) as *mut u8
}

#[no_mangle]
pub extern "C" fn proxy_abi_version_0_2_1() {}
#[no_mangle]
pub extern "C" fn proxy_on_vm_start(_: u32, _: usize) -> u32 { 1 }
#[no_mangle]
pub extern "C" fn proxy_on_configure(_: u32, _: usize) -> u32 { 1 }
#[no_mangle]
pub extern "C" fn proxy_on_context_create(context: u32, parent: u32) {
    if parent != 0 { HEADS.with(|heads| { heads.borrow_mut().insert(context, Head::default()); }); }
}
#[no_mangle]
pub extern "C" fn proxy_on_new_connection(_: u32) -> u32 { 0 }
#[no_mangle]
pub extern "C" fn proxy_on_done(_: u32) -> u32 { 1 }
#[no_mangle]
pub extern "C" fn proxy_on_delete(context: u32) {
    HEADS.with(|heads| { heads.borrow_mut().remove(&context); });
}

#[no_mangle]
pub unsafe extern "C" fn proxy_on_downstream_data(context: u32, size: usize, _: u32) -> u32 {
    if HEADS.with(|heads| heads.borrow().get(&context).is_some_and(|head| head.failed)) { return 1; }
    if size == 0 || HEADS.with(|heads| heads.borrow().get(&context).is_none_or(|head| head.complete)) { return 0; }
    let mut data = std::ptr::null_mut();
    let mut length = 0;
    // A complete legal head fits here; body/pipelined bytes need no inspection.
    if proxy_get_buffer_bytes(2, 0, size.min(8193), &mut data, &mut length) != 0 {
        HEADS.with(|heads| { if let Some(head) = heads.borrow_mut().get_mut(&context) { head.failed = true; } });
        let _ = proxy_close_stream(2); // Close this downstream connection, never abort the VM.
        return 1;
    }
    let bytes = Box::from_raw(std::ptr::slice_from_raw_parts_mut(data, length));
    let reject = HEADS.with(|heads| heads.borrow_mut().get_mut(&context).is_some_and(|head| head.reject(&bytes)));
    if reject {
        // NUL is invalid in every unfinished request-line/header parser state.
        // Make the existing HCM issue its framed 400; no HTTP routing can occur.
        let invalid = b"\0\r\n\r\n";
        if proxy_set_buffer_bytes(2, 0, size, invalid.as_ptr(), invalid.len()) != 0 {
            HEADS.with(|heads| { if let Some(head) = heads.borrow_mut().get_mut(&context) { head.failed = true; } });
            let _ = proxy_close_stream(2);
            return 1;
        }
        HEADS.with(|heads| { if let Some(head) = heads.borrow_mut().get_mut(&context) { head.complete = true; } });
    }
    0 // Continue, including partial heads: the HCM owns timeouts and replies.
}

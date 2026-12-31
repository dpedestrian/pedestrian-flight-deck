//! Pictures of a small part of one window, for the readers that look at the game (`screen_position.rs`).
//!
//! They are taken with Windows.Graphics.Capture. It is the public way that
//! - gives one window and never what lies over it, such as a chat overlay or a notice of another program
//!   (Desktop Duplication and a copy of the screen by GDI give all that is on the monitor);
//! - works for borderless and for today's full screen, which Windows composes like a window (GDI gives black
//!   for a true exclusive full screen; whether this one does better there has not been tried);
//! - needs nothing inside the game: no hook, no handle to its process, no library loaded into it.
//!
//! Windows only fills a new picture when there is room for one, and there is room for one. So for each reading
//! Windows copies one picture, not one for every frame of the game. The whole window's picture stays on the
//! graphics card: only the part asked for is copied to where the deck can see it, and it is never saved.
//!
//! The pictures are asked for in 16-bit floats. On an ordinary screen 1 is the brightest white. With HDR on, white is
//! brighter than that: how much is a setting of Windows for ordinary programs, and of the game for its own picture. So a
//! reader has to measure how bright its text is. In 8-bit colours all of it would be cut to the same white, and white
//! text would drown in a bright scene.

use std::sync::{Once, OnceLock};
use std::time::{Duration, Instant};

use windows::core::{factory, Interface, Result};
use windows::Graphics::Capture::{Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::{HMODULE, HWND, POINT, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_BOX, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC,
    D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::System::Com::CoIncrementMTAUsage;
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::UI::WindowsAndMessaging::GetClientRect;

/// How long to wait for a fresh picture. A game draws one within this time.
const FRESH: Duration = Duration::from_millis(150);

/// A part of a window without its frame and title bar, as shares of its width and height: 0.5 is the middle.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Region {
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
}

/// What a region showed.
pub struct Picture {
    /// Red, green and blue as the eye sees them: 0 is black, 1 the white of an ordinary screen, more only with HDR.
    pub pixels: Vec<[f32; 3]>,
    pub width: usize,
    pub height: usize,
}

/// Takes pictures of one window while it lives. The thread needs `RoInitialize`, and to be aware of each monitor's scale.
pub struct Camera {
    window: isize,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    shared: IDirect3DDevice,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    size: SizeInt32,
}

impl Drop for Camera {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

/// Keeps the Windows Runtime loaded until the deck ends. Without it, Windows unloads it when the last thread that uses it
/// stops, while threads of the capture or of the text recognition still run in it: that ended the whole deck each time a
/// reader stopped. A camera sees to it. A thread that uses the runtime without one has to call it first.
pub fn keep_runtime() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // SAFETY: a plain call. It is never undone, on purpose.
        let _ = unsafe { CoIncrementMTAUsage() };
    });
}

impl Camera {
    pub fn on(window: isize) -> Result<Self> {
        keep_runtime();
        let (mut device, mut context) = (None, None);
        // SAFETY: plain calls with places for their results that outlive them.
        let (device, context, shared, item) = unsafe {
            D3D11CreateDevice(
                None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None,
                D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context),
            )?;
            let device: ID3D11Device = device.ok_or_else(windows::core::Error::empty)?;
            let shared: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)?.cast()?;
            let maker = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
            let item: GraphicsCaptureItem = maker.CreateForWindow(HWND(window as *mut _))?;
            (device, context.ok_or_else(windows::core::Error::empty)?, shared, item)
        };
        let size = item.Size()?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&shared, DirectXPixelFormat::R16G16B16A16Float, 1, size)?;
        let session = pool.CreateCaptureSession(&item)?;
        // Without the yellow frame and the mouse pointer. Windows 10 can't leave the frame out.
        let _ = session.SetIsBorderRequired(false);
        let _ = session.SetIsCursorCaptureEnabled(false);
        session.StartCapture()?;
        Ok(Self { window, device, context, shared, pool, session, size })
    }

    pub fn window(&self) -> isize {
        self.window
    }

    /// The width and height of the window without its frame, in pixels.
    pub fn size(&self) -> Result<(u32, u32)> {
        let mut inner = RECT::default();
        // SAFETY: `inner` outlives the call.
        unsafe { GetClientRect(HWND(self.window as *mut _), &mut inner)? };
        Ok((inner.right as u32, inner.bottom as u32))
    }

    /// What the window shows now in this region, and when Windows took the picture. None if the window drew nothing new,
    /// or just got another size: then the next try gives a picture.
    pub fn take(&mut self, region: Region) -> Result<Option<(Picture, i64)>> {
        // The one that waits is as old as the last reading. Taking it makes room for a new one.
        while let Ok(old) = self.pool.TryGetNextFrame() {
            old.Close()?;
        }
        let asked = Instant::now();
        let frame = loop {
            if let Ok(frame) = self.pool.TryGetNextFrame() {
                break frame;
            }
            if asked.elapsed() > FRESH {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(2));
        };
        let now = frame.ContentSize()?;
        if (now.Width, now.Height) != (self.size.Width, self.size.Height) {
            // This picture was cut to the old size.
            frame.Close()?;
            self.size = now;
            self.pool.Recreate(&self.shared, DirectXPixelFormat::R16G16B16A16Float, 1, now)?;
            return Ok(None);
        }
        let at = crate::game_log::now_unix_ms() - age_ms(&frame)?;
        let picture = self.copy(&frame, region);
        frame.Close()?;
        Ok(picture?.map(|picture| (picture, at)))
    }

    /// Copies the region, and nothing else, from the graphics card.
    fn copy(&self, frame: &Direct3D11CaptureFrame, region: Region) -> Result<Option<Picture>> {
        let window = HWND(self.window as *mut _);
        // SAFETY: every structure outlives the call it is given to, and the mapped rows are read within the size
        // the texture was made with, before it is unmapped.
        unsafe {
            // The picture is of the whole window. In a window with a title bar the game starts below it.
            let (mut outer, mut inner, mut corner) = (RECT::default(), RECT::default(), POINT::default());
            DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, (&raw mut outer).cast(), std::mem::size_of::<RECT>() as u32)?;
            GetClientRect(window, &mut inner)?;
            ClientToScreen(window, &mut corner).ok()?;
            let source: ID3D11Texture2D = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()?;
            let mut shape = D3D11_TEXTURE2D_DESC::default();
            source.GetDesc(&mut shape);
            let across = part(region.left, region.width, inner.right, corner.x - outer.left, self.size.Width.min(shape.Width as i32));
            let down = part(region.top, region.height, inner.bottom, corner.y - outer.top, self.size.Height.min(shape.Height as i32));
            let (Some((left, right)), Some((top, bottom))) = (across, down) else { return Ok(None) };
            shape.Width = right - left;
            shape.Height = bottom - top;
            shape.Usage = D3D11_USAGE_STAGING;
            shape.BindFlags = 0;
            shape.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            shape.MiscFlags = 0;
            let mut target = None;
            self.device.CreateTexture2D(&shape, None, Some(&mut target))?;
            let target = target.ok_or_else(windows::core::Error::empty)?;
            let from = D3D11_BOX { left, top, front: 0, right, bottom, back: 1 };
            self.context.CopySubresourceRegion(&target, 0, 0, 0, 0, &source, 0, Some(&from));
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context.Map(&target, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let (width, height) = (shape.Width as usize, shape.Height as usize);
            let seen = seen();
            let mut pixels = Vec::with_capacity(width * height);
            for row in 0..height {
                let start = mapped.pData.cast::<u8>().add(row * mapped.RowPitch as usize).cast::<[u16; 4]>();
                pixels.extend(std::slice::from_raw_parts(start, width).iter().map(|p| [p[0], p[1], p[2]].map(|c| seen[c as usize])));
            }
            self.context.Unmap(&target, 0);
            Ok(Some(Picture { pixels, width, height }))
        }
    }
}

/// Where a share of the window lies in the picture, from and to, in pixels. `inner` is the window's size without its
/// frame, `offset` how thick the frame is at the start, `end` the size of the picture.
fn part(start: f32, share: f32, inner: i32, offset: i32, end: i32) -> Option<(u32, u32)> {
    let offset = offset.max(0);
    let end = end.min(offset + inner);
    let pixel = |at: f32| ((at.clamp(0.0, 1.0) * inner as f32).round() as i32 + offset).min(end);
    let (from, to) = (pixel(start), pixel(start + share));
    (to > from).then_some((from as u32, to as u32))
}

/// How bright the eye sees each 16-bit float, by its bits. A table, as there are only 65536 of them.
fn seen() -> &'static [f32] {
    static TABLE: OnceLock<Vec<f32>> = OnceLock::new();
    TABLE.get_or_init(|| (0..=u16::MAX).map(|bits| as_seen(half(bits))).collect())
}

/// Windows gives light in proportion to its strength. The eye sees dark differences better, which is how
/// ordinary pictures store it (the sRGB curve). It goes on in the same way above 1, up to HDR's brightest.
fn as_seen(light: f32) -> f32 {
    const BRIGHTEST: f32 = 125.0; // 10,000 nits, as 1 is 80 nits.
    let light = if light.is_nan() { 0.0 } else { light.clamp(0.0, BRIGHTEST) };
    if light <= 0.003_130_8 { light * 12.92 } else { 1.055 * light.powf(1.0 / 2.4) - 0.055 }
}

/// A 16-bit float: a sign, 5 bits of exponent and 10 of fraction.
fn half(bits: u16) -> f32 {
    let sign = if bits >> 15 == 1 { -1.0 } else { 1.0 };
    let (exponent, fraction) = (i32::from(bits >> 10 & 31), f32::from(bits & 1023) / 1024.0);
    match exponent {
        0 => sign * fraction * 2f32.powi(-14),
        31 if fraction == 0.0 => sign * f32::INFINITY,
        31 => f32::NAN,
        _ => sign * (1.0 + fraction) * 2f32.powi(exponent - 15),
    }
}

/// How long ago Windows took the picture.
fn age_ms(frame: &Direct3D11CaptureFrame) -> Result<i64> {
    let taken = frame.SystemRelativeTime()?.Duration; // In 100 ns, on the performance counter's clock.
    let (mut now, mut a_second) = (0, 0);
    // SAFETY: both places outlive the calls.
    unsafe {
        QueryPerformanceCounter(&mut now)?;
        QueryPerformanceFrequency(&mut a_second)?;
    }
    let now = (i128::from(now) * 10_000_000 / i128::from(a_second.max(1))) as i64;
    Ok(((now - taken) / 10_000).max(0))
}

/// A window that draws like a game, through a swap chain of the graphics card. It is made far outside every screen and
/// never gets the focus, so nobody sees it.
#[cfg(test)]
pub mod stand_in {
    use std::sync::{mpsc, Arc, Mutex};
    use std::thread::JoinHandle;

    use windows::core::w;
    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::Graphics::Direct3D11::D3D11_BIND_FLAG;
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_SAMPLE_DESC};
    use windows::Win32::Graphics::Dxgi::{
        IDXGIAdapter, IDXGIFactory2, DXGI_PRESENT, DXGI_SWAP_CHAIN_DESC1, DXGI_SWAP_EFFECT_FLIP_DISCARD, DXGI_USAGE_RENDER_TARGET_OUTPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW, RegisterClassW, SetWindowPos, ShowWindow, MSG,
        PM_REMOVE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER, SW_SHOWNOACTIVATE, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
    };

    use super::*;

    pub const OUTSIDE: i32 = -20_000;

    /// What it shows: red, green and blue of each pixel, as light (1 is the white of an ordinary screen).
    #[derive(Clone)]
    pub struct Scene {
        pub pixels: Vec<[f32; 3]>,
        pub width: usize,
        pub height: usize,
    }

    /// A scene in the bytes of the swap chain.
    struct Bytes {
        bytes: Vec<u8>,
        width: u32,
        height: u32,
    }

    pub struct StandIn {
        pub window: isize,
        hdr: bool,
        next: Arc<Mutex<Option<Arc<Bytes>>>>,
        shown: mpsc::Receiver<()>,
        thread: Option<JoinHandle<()>>,
    }

    unsafe extern "system" fn procedure(window: HWND, message: u32, a: WPARAM, b: LPARAM) -> LRESULT {
        DefWindowProcW(window, message, a, b)
    }

    fn bytes(scene: &Scene, hdr: bool) -> Arc<Bytes> {
        let mut bytes = Vec::with_capacity(scene.pixels.len() * if hdr { 8 } else { 4 });
        for p in &scene.pixels {
            if hdr {
                [p[0], p[1], p[2], 1.0].into_iter().for_each(|c| bytes.extend(to_half(c).to_le_bytes()));
            } else {
                bytes.extend([p[2], p[1], p[0], 1.0].map(|c| (as_seen(c.min(1.0)) * 255.0).round() as u8));
            }
        }
        Arc::new(Bytes { bytes, width: scene.width as u32, height: scene.height as u32 })
    }

    impl StandIn {
        /// `hdr`: draws in 16-bit floats, else in 8-bit colours.
        pub fn shows(scene: Scene, hdr: bool) -> Self {
            let next = Arc::new(Mutex::new(Some(bytes(&scene, hdr))));
            let (tell, told) = mpsc::channel();
            let (tell_shown, shown) = mpsc::channel();
            let scene = Arc::clone(&next);
            let thread = std::thread::spawn(move || unsafe { run(&scene, hdr, &tell, &tell_shown).unwrap() });
            let window = told.recv().unwrap();
            shown.recv().unwrap();
            Self { window, hdr, next, shown, thread: Some(thread) }
        }
        /// Returns when it has been drawn a few times.
        pub fn show(&self, scene: Scene) {
            let scene = bytes(&scene, self.hdr);
            *self.next.lock().unwrap() = Some(scene);
            self.shown.recv().unwrap();
        }
    }

    impl Drop for StandIn {
        fn drop(&mut self) {
            *self.next.lock().unwrap() = None;
            let _ = self.thread.take().unwrap().join();
        }
    }

    unsafe fn run(next: &Mutex<Option<Arc<Bytes>>>, hdr: bool, tell: &mpsc::Sender<isize>, shown: &mpsc::Sender<()>) -> Result<()> {
        let class = WNDCLASSW { lpfnWndProc: Some(procedure), lpszClassName: w!("stand-in game picture"), ..Default::default() };
        RegisterClassW(&class); // Fails harmlessly if another test did it before.
        let mut now = next.lock().unwrap().clone().unwrap();
        let window = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, w!("stand-in game picture"), w!(""), WS_POPUP, OUTSIDE, OUTSIDE,
            now.width as i32, now.height as i32, None, None, None, None,
        )?;
        let _ = ShowWindow(window, SW_SHOWNOACTIVATE);
        let (mut device, mut context) = (None, None);
        D3D11CreateDevice(
            None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION,
            Some(&mut device), None, Some(&mut context),
        )?;
        let (device, context) = (device.unwrap(), context.unwrap());
        let adapter: IDXGIAdapter = device.cast::<IDXGIDevice>()?.GetAdapter()?;
        let makes: IDXGIFactory2 = adapter.GetParent()?;
        let format = if hdr { DXGI_FORMAT_R16G16B16A16_FLOAT } else { DXGI_FORMAT_B8G8R8A8_UNORM };
        let shape = DXGI_SWAP_CHAIN_DESC1 {
            Width: now.width,
            Height: now.height,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
            BufferCount: 2,
            SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
            ..Default::default()
        };
        let chain = makes.CreateSwapChainForHwnd(&device, window, &shape, None, None)?;
        let texture = |scene: &Bytes| -> Result<ID3D11Texture2D> {
            let shape = D3D11_TEXTURE2D_DESC {
                Width: scene.width, Height: scene.height, MipLevels: 1, ArraySize: 1, Format: format,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, BindFlags: D3D11_BIND_FLAG(8).0 as u32, ..Default::default()
            };
            let data = windows::Win32::Graphics::Direct3D11::D3D11_SUBRESOURCE_DATA {
                pSysMem: scene.bytes.as_ptr().cast(), SysMemPitch: scene.bytes.len() as u32 / scene.height, SysMemSlicePitch: 0,
            };
            let mut made = None;
            device.CreateTexture2D(&shape, Some(&data), Some(&mut made))?;
            Ok(made.unwrap())
        };
        let mut drawn = texture(&now)?;
        tell.send(window.0 as isize).unwrap();
        let mut drawn_times = 0;
        loop {
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&message);
            }
            let Some(next) = next.lock().unwrap().clone() else { break };
            if !Arc::ptr_eq(&next, &now) {
                if (next.width, next.height) != (now.width, now.height) {
                    let (w, h) = (next.width as i32, next.height as i32);
                    SetWindowPos(window, None, 0, 0, w, h, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOZORDER)?;
                    context.ClearState();
                    chain.ResizeBuffers(0, next.width, next.height, format, Default::default())?;
                }
                drawn = texture(&next)?;
                now = next;
                drawn_times = 0;
            }
            let back: ID3D11Texture2D = chain.GetBuffer(0)?;
            context.CopyResource(&back, &drawn);
            drop(back);
            chain.Present(0, DXGI_PRESENT(0)).ok()?;
            drawn_times += 1;
            if drawn_times == 5 {
                let _ = shown.send(());
            }
            std::thread::sleep(Duration::from_millis(16));
        }
        DestroyWindow(window)
    }

    /// The nearest 16-bit float. Only for values that are not below 0.
    pub fn to_half(value: f32) -> u16 {
        let bits = value.to_bits();
        let exponent = (bits >> 23) as i32 - 127 + 15;
        match exponent {
            31.. => 0x7bff,
            1..=30 => ((((exponent as u32) << 23 | bits & 0x7f_ffff) + 0x1000) >> 13).min(0x7bff) as u16,
            _ => (value * 2f32.powi(24)).round() as u16,
        }
    }
}

#[cfg(test)]
mod tests {
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
    use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};

    use super::stand_in::{to_half, Scene, StandIn};
    use super::*;

    #[test]
    fn reads_16_bit_floats() {
        for (bits, value) in [(0x0000, 0.0), (0x3c00, 1.0), (0xc000, -2.0), (0x3555, 0.333_251_95), (0x0001, 5.960_464_5e-8), (0x7bff, 65504.0)] {
            assert_eq!(half(bits), value);
        }
        assert!(half(0x7c01).is_nan() && half(0x7c00).is_infinite());
        assert_eq!((to_half(1.0), to_half(0.0), to_half(2.0)), (0x3c00, 0, 0x4000));
        assert!((0..0x7bff).all(|bits| to_half(half(bits)) == bits));
        // Nothing a picture can hold gives a number that is not one.
        assert!(seen().iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!((as_seen(1.0) - 1.0).abs() < 1e-5 && (as_seen(0.214_04) - 0.5).abs() < 1e-3 && as_seen(4.0) > 1.8);
    }

    #[test]
    fn a_region_stays_inside_the_window() {
        assert_eq!(part(0.5, 0.25, 1000, 0, 1000), Some((500, 750)));
        assert_eq!(part(0.5, 0.25, 1000, 30, 1030), Some((530, 780))); // Below a title bar.
        assert_eq!(part(0.9, 0.5, 1000, 0, 1000), Some((900, 1000)));
        assert_eq!(part(0.9, 0.5, 1000, 0, 950), Some((900, 950)));
        assert_eq!(part(1.0, 0.5, 1000, 0, 1000), None);
        assert_eq!(part(f32::NAN, 0.5, 1000, 0, 1000), None);
        assert_eq!(part(0.0, 1.0, 0, 0, 0), None);
    }

    /// Every pixel tells where it is, by red and green. Blue is white's all over, to measure how bright white comes out.
    fn chart(width: usize, height: usize, white: f32) -> Scene {
        let pixels = (0..width * height)
            .map(|i| {
                let (x, y) = (i % width, i / width);
                [((x / 8) % 32) as f32 / 31.0 * white, ((y / 8) % 32) as f32 / 31.0 * white, white]
            })
            .collect();
        Scene { pixels, width, height }
    }

    #[test]
    #[ignore = "makes a window outside the screens"]
    fn takes_a_region_of_a_live_window() {
        // SAFETY: for this test's own thread.
        unsafe {
            RoInitialize(RO_INIT_MULTITHREADED).unwrap();
            SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        for (name, width, height, hdr, white) in
            [("8 bit 1080p", 1920, 1080, false, 1.0), ("8 bit 4K", 3840, 2160, false, 1.0), ("float 4K, white 1", 3840, 2160, true, 1.0), ("float 4K, white 4", 3840, 2160, true, 4.0)]
        {
            let scene = chart(width, height, white);
            let window = StandIn::shows(scene.clone(), hdr);
            let mut camera = Camera::on(window.window).unwrap();
            assert_eq!(camera.size().unwrap(), (width as u32, height as u32));
            // The place a signature reader would ask for, and the corner of this module's first user.
            for region in [
                Region { left: 0.46, top: 0.335, width: 300.0 / 3840.0, height: 110.0 / 2160.0 },
                Region { left: 0.45, top: 0.0, width: 0.55, height: 0.25 },
            ] {
                let (mut times, mut missed) = (Vec::new(), 0);
                let mut last = None;
                for _ in 0..12 {
                    std::thread::sleep(Duration::from_millis(60));
                    let begun = Instant::now();
                    match camera.take(region).unwrap() {
                        Some((picture, at)) => {
                            times.push(begun.elapsed().as_secs_f32() * 1000.0);
                            assert!((0..1000).contains(&(crate::game_log::now_unix_ms() - at)), "taken at a wrong time");
                            last = Some(picture);
                        }
                        None => missed += 1,
                    }
                }
                times.sort_by(f32::total_cmp);
                let Some(picture) = last else { panic!("{name}: no picture at all") };
                let (x0, y0) = ((region.left * width as f32).round() as usize, (region.top * height as f32).round() as usize);
                // An 8-bit window's white is as bright as Windows' setting says, if its screen has HDR on.
                let light = |seen: f32| if seen <= 0.04045 { seen / 12.92 } else { ((seen + 0.055) / 1.055).powf(2.4) };
                let mut blue: Vec<f32> = picture.pixels.iter().map(|p| light(p[2])).collect();
                blue.sort_by(f32::total_cmp);
                let brighter = if hdr { 1.0 } else { blue[blue.len() / 2] };
                let mut worst = 0f32;
                for (i, got) in picture.pixels.iter().enumerate() {
                    let want = scene.pixels[(y0 + i / picture.width) * width + x0 + i % picture.width];
                    for (g, w) in got.iter().zip(want) {
                        let w = if hdr { w } else { light((as_seen(w) * 255.0).round() / 255.0) };
                        worst = worst.max((g - as_seen(w * brighter)).abs());
                    }
                }
                println!(
                    "{name}: {}x{} px, {} pictures, {missed} missed, median {:.1} ms, longest {:.1} ms, worst difference {worst:.4}, white is {:.2}",
                    picture.width, picture.height, times.len(), times[times.len() / 2], times[times.len() - 1], blue[blue.len() / 2]
                );
                assert!(worst < 0.01 && missed < 6);
            }
        }
    }
}

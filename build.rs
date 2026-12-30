fn main() {
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/app.ico");
        res.set("ProductName", "QSurf");
        res.set("FileDescription", "QSurf");
        res.set("OriginalFilename", "QSurf.exe");
        let _ = res.compile();
    }
}

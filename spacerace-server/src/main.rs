use std::{env, io, path::PathBuf};

use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> io::Result<()> {
    let address = env::var("BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:5000".into());
    let web_root = env::var_os("WEB_ROOT")
        .map(PathBuf::from)
        .or_else(|| {
            let web = env::current_exe().ok()?.parent()?.join("web");
            web.join("index.html").is_file().then_some(web)
        })
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../web"));
    let listener = TcpListener::bind(address).await?;
    println!("SpaceRacers listening on http://{}", listener.local_addr()?);
    spacerace_server::serve(listener, web_root).await
}

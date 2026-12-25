#![forbid(unsafe_code)]

//! Thin binary entry point for the opt-in Axum API adapter.

use std::net::SocketAddr;
use std::process::ExitCode;
use std::time::Duration;

use tokio::net::TcpListener;
use toolboxd_api::config::DEFAULT_BIND_ADDR;
use toolboxd_api::{ApiConfig, AppState, RateLimitCleanup, build_router_with_state};

#[tokio::main]
async fn main() -> ExitCode {
    init_tracing();
    let config = match ApiConfig::from_env() {
        Ok(config) => config,
        Err(error) => {
            tracing::error!(target: "toolboxd_api", error = %error, "invalid API configuration");
            return ExitCode::FAILURE;
        }
    };
    let bind_addr = std::env::var("API_BIND_ADDR").unwrap_or_else(|_| DEFAULT_BIND_ADDR.to_owned());
    let addr: SocketAddr = match bind_addr.parse() {
        Ok(addr) => addr,
        Err(_) => {
            tracing::error!(target: "toolboxd_api", "invalid API_BIND_ADDR");
            return ExitCode::FAILURE;
        }
    };
    let listener = match TcpListener::bind(addr).await {
        Ok(listener) => listener,
        Err(_) => {
            tracing::error!(target: "toolboxd_api", "failed to bind API listener");
            return ExitCode::FAILURE;
        }
    };
    let (app, cleanup) = build_router_with_state(config, AppState::default());
    spawn_rate_limit_cleanup(cleanup);
    tracing::info!(target: "toolboxd_api", "api listening");
    let serve = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal());
    if serve.await.is_err() {
        tracing::error!(target: "toolboxd_api", "API server stopped with an error");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::try_from_env("API_LOG")
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("toolboxd_api=info"));
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .with_ansi(false)
        .compact();
    if subscriber.try_init().is_err() {
        tracing::warn!(target: "toolboxd_api", "tracing subscriber already initialized");
    }
}

fn spawn_rate_limit_cleanup(cleanup: RateLimitCleanup) {
    let result = std::thread::Builder::new()
        .name("rate-limit-cleanup".to_owned())
        .spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(60));
                cleanup.retain_recent();
            }
        });
    if result.is_err() {
        tracing::warn!(target: "toolboxd_api", "rate limit cleanup thread unavailable");
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    {
        let terminate = async {
            match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
                Ok(mut signal) => {
                    let _ = signal.recv().await;
                }
                Err(_) => std::future::pending::<()>().await,
            }
        };
        tokio::select! {
            _ = ctrl_c => {}
            _ = terminate => {}
        }
    }

    #[cfg(not(unix))]
    {
        ctrl_c.await;
    }
}

#![allow(dead_code)]

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::header;
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use toolboxd_api::ApiConfig;
use toolboxd_api::build_router;
use tower::ServiceExt;

const BOUNDARY: &str = "----toolboxdtestboundary";
const PEER_PORT: u16 = 41000;

pub fn peer_addr(octet: u8) -> SocketAddr {
    let ip = IpAddr::V4(Ipv4Addr::new(127, 0, 0, octet));
    SocketAddr::new(ip, PEER_PORT)
}

pub fn fixture(name: &str) -> Vec<u8> {
    let path = format!("{}/../../fixtures/csv/{name}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read(&path).unwrap_or_else(|err| panic!("fixture {name} readable: {err}"))
}

pub fn synthetic_watchlist(rows: usize) -> Vec<u8> {
    let mut csv = String::from("Date,Name,Year,Letterboxd URI\n");
    for index in 0..rows {
        csv.push_str(&format!(
            "2024-01-01,Synthetic Film {index},2001,https://boxd.it/a{index:05}\n"
        ));
    }
    csv.into_bytes()
}

#[derive(Clone)]
pub struct Part {
    pub name: &'static str,
    pub filename: Option<String>,
    pub content_type: Option<&'static str>,
    pub data: Vec<u8>,
}

impl Part {
    pub fn file(filename: &str, data: &[u8]) -> Self {
        Self {
            name: "watchlist",
            filename: Some(filename.to_owned()),
            content_type: Some("text/csv"),
            data: data.to_vec(),
        }
    }

    pub fn nameless_file(data: &[u8]) -> Self {
        Self {
            name: "watchlist",
            filename: None,
            content_type: Some("text/csv"),
            data: data.to_vec(),
        }
    }

    pub fn label(label: &str) -> Self {
        Self {
            name: "label",
            filename: None,
            content_type: None,
            data: label.as_bytes().to_vec(),
        }
    }

    pub fn options(options: &str) -> Self {
        Self {
            name: "options",
            filename: None,
            content_type: Some("application/json"),
            data: options.as_bytes().to_vec(),
        }
    }

    pub fn metadata(metadata: &str) -> Self {
        Self {
            name: "metadata",
            filename: None,
            content_type: Some("application/json"),
            data: metadata.as_bytes().to_vec(),
        }
    }

    pub fn raw(name: &'static str, data: &[u8]) -> Self {
        Self {
            name,
            filename: None,
            content_type: None,
            data: data.to_vec(),
        }
    }
}

pub fn multipart_body(parts: &[Part]) -> Vec<u8> {
    let mut body = Vec::new();
    for part in parts {
        body.extend_from_slice(format!("--{BOUNDARY}\r\n").as_bytes());
        let name = part.name;
        let mut disposition = format!("Content-Disposition: form-data; name=\"{name}\"");
        if let Some(filename) = &part.filename {
            disposition.push_str(&format!("; filename=\"{filename}\""));
        }
        body.extend_from_slice(disposition.as_bytes());
        body.extend_from_slice(b"\r\n");
        if let Some(content_type) = part.content_type {
            body.extend_from_slice(format!("Content-Type: {content_type}\r\n").as_bytes());
        }
        body.extend_from_slice(b"\r\n");
        body.extend_from_slice(&part.data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    body
}

pub fn multipart_request(path: &str, parts: &[Part]) -> Request<Body> {
    let body = multipart_body(parts);
    let content_type = format!("multipart/form-data; boundary={BOUNDARY}");
    let mut request = Request::builder()
        .method(Method::POST)
        .uri(path)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, body.len().to_string())
        .body(Body::from(body))
        .expect("request builds");
    request.extensions_mut().insert(ConnectInfo(peer_addr(1)));
    request
}

pub fn post_request(path: &str, content_type: &str, body: &[u8]) -> Request<Body> {
    let mut request = Request::builder()
        .method(Method::POST)
        .uri(path)
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body.to_vec()))
        .expect("request builds");
    request.extensions_mut().insert(ConnectInfo(peer_addr(1)));
    request
}

pub fn get_request(path: &str) -> Request<Body> {
    let mut request = Request::builder()
        .method(Method::GET)
        .uri(path)
        .body(Body::empty())
        .expect("request builds");
    request.extensions_mut().insert(ConnectInfo(peer_addr(1)));
    request
}

pub fn get_request_without_connect_info(path: &str) -> Request<Body> {
    Request::builder()
        .method(Method::GET)
        .uri(path)
        .body(Body::empty())
        .expect("request builds")
}

pub fn preflight_request(path: &str, origin: &str, method: &str) -> Request<Body> {
    let mut request = Request::builder()
        .method(Method::OPTIONS)
        .uri(path)
        .header(header::ORIGIN, origin)
        .header(header::ACCESS_CONTROL_REQUEST_METHOD, method)
        .body(Body::empty())
        .expect("request builds");
    request.extensions_mut().insert(ConnectInfo(peer_addr(1)));
    request
}

pub fn with_origin(mut request: Request<Body>, origin: &str) -> Request<Body> {
    if let Ok(value) = origin.parse::<HeaderValue>() {
        request.headers_mut().insert(header::ORIGIN, value);
    }
    request
}

pub async fn send(app: Router, request: Request<Body>) -> (StatusCode, HeaderMap, Vec<u8>) {
    let response = app.oneshot(request).await.expect("router is infallible");
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("response body collects")
        .to_bytes();
    (status, headers, bytes.to_vec())
}

pub async fn call_default(request: Request<Body>) -> (StatusCode, HeaderMap, Vec<u8>) {
    call_with(ApiConfig::default(), request).await
}

pub async fn call_with(
    config: ApiConfig,
    request: Request<Body>,
) -> (StatusCode, HeaderMap, Vec<u8>) {
    send(build_router(config), request).await
}

pub fn json_body(body: &[u8]) -> Value {
    serde_json::from_slice(body).expect("response body is JSON")
}

pub fn text(body: &[u8]) -> String {
    String::from_utf8_lossy(body).into_owned()
}

pub fn header_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_owned())
}

pub fn error_code(body: &[u8]) -> String {
    json_body(body)
        .get("error")
        .and_then(|error| error.get("code"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

pub fn assert_json_content_type(headers: &HeaderMap) {
    assert_eq!(
        header_value(headers, "content-type").as_deref(),
        Some("application/json")
    );
}

pub fn assert_error(
    status: StatusCode,
    headers: &HeaderMap,
    body: &[u8],
    expected_status: StatusCode,
    expected_code: &str,
) {
    assert_eq!(status, expected_status);
    assert_json_content_type(headers);
    assert_eq!(error_code(body), expected_code);
    let parsed = json_body(body);
    let error = parsed.get("error").expect("error object present");
    assert!(error.get("message").and_then(Value::as_str).is_some());
    assert!(error.get("details").and_then(Value::as_array).is_some());
}

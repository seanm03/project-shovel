mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use serde_json::{Value, json};
use toolboxd_api::ApiConfig;
use toolboxd_api::AppState;
use toolboxd_api::build_router_with_state;
use toolboxd_api::config::MetadataConfig;
use toolboxd_api::config::SecretString;
use toolboxd_api::metadata::BoxFuture;
use toolboxd_api::metadata::TmdbEndpoint;
use toolboxd_api::metadata::TmdbTransport;
use toolboxd_api::metadata::TmdbTransportError;
use toolboxd_api::metadata::TmdbTransportRequest;
use toolboxd_api::metadata::TmdbTransportResponse;
use toolboxd_core::limits::MAX_METADATA_BYTES;
use toolboxd_core::tmdb::MAX_TMDB_RESPONSE_BYTES;
use url::Url;

use common::*;

#[derive(Clone)]
enum MockOutcome {
    Json(Value),
    Delayed(Duration, Value),
    Status {
        status: u16,
        retry_after: Option<u64>,
    },
    Error(TmdbTransportError),
    RawBody {
        status: u16,
        body: Vec<u8>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RecordedCall {
    endpoint: TmdbEndpoint,
    url: String,
}

type Handler = dyn Fn(&TmdbTransportRequest) -> MockOutcome + Send + Sync;

struct MockTransport {
    handler: Box<Handler>,
    calls: Mutex<Vec<RecordedCall>>,
    active: AtomicUsize,
    max_active: AtomicUsize,
}

impl MockTransport {
    fn new<F>(handler: F) -> Arc<Self>
    where
        F: Fn(&TmdbTransportRequest) -> MockOutcome + Send + Sync + 'static,
    {
        Arc::new(Self {
            handler: Box::new(handler),
            calls: Mutex::new(Vec::new()),
            active: AtomicUsize::new(0),
            max_active: AtomicUsize::new(0),
        })
    }

    fn calls(&self) -> Vec<RecordedCall> {
        self.calls.lock().expect("calls lock").clone()
    }

    fn max_active(&self) -> usize {
        self.max_active.load(Ordering::SeqCst)
    }
}

impl TmdbTransport for MockTransport {
    fn get<'a>(
        &'a self,
        request: TmdbTransportRequest,
    ) -> BoxFuture<'a, Result<TmdbTransportResponse, TmdbTransportError>> {
        Box::pin(async move {
            self.calls.lock().expect("calls lock").push(RecordedCall {
                endpoint: request.endpoint,
                url: request.url.clone(),
            });
            let active = self.active.fetch_add(1, Ordering::SeqCst) + 1;
            self.max_active.fetch_max(active, Ordering::SeqCst);
            let outcome = (self.handler)(&request);
            let result = match outcome {
                MockOutcome::Json(value) => Ok(json_response(value)),
                MockOutcome::Delayed(delay, value) => {
                    tokio::time::sleep(delay).await;
                    Ok(json_response(value))
                }
                MockOutcome::Status {
                    status,
                    retry_after,
                } => Ok(TmdbTransportResponse {
                    status,
                    retry_after,
                    body: b"{}".to_vec(),
                }),
                MockOutcome::Error(error) => Err(error),
                MockOutcome::RawBody { status, body } => Ok(TmdbTransportResponse {
                    status,
                    retry_after: None,
                    body,
                }),
            };
            self.active.fetch_sub(1, Ordering::SeqCst);
            result
        })
    }
}

fn json_response(value: Value) -> TmdbTransportResponse {
    TmdbTransportResponse {
        status: 200,
        retry_after: None,
        body: serde_json::to_vec(&value).expect("mock json"),
    }
}

fn config() -> MetadataConfig {
    MetadataConfig {
        enabled: true,
        read_access_token: SecretString::from_raw(Some("test-token".to_owned())),
        api_key: SecretString::default(),
        max_films: 250,
        batch_size: 25,
        concurrency: 4,
        upstream_timeout: Duration::from_secs(4),
    }
}

fn config_with(max_films: usize, batch_size: usize, concurrency: usize) -> MetadataConfig {
    MetadataConfig {
        max_films,
        batch_size,
        concurrency,
        ..config()
    }
}

fn app_with(transport: Arc<MockTransport>, config: MetadataConfig) -> Router {
    let state = AppState::default().with_metadata_transport(config, transport);
    build_router_with_state(ApiConfig::default(), state).0
}

async fn send_with(
    transport: Arc<MockTransport>,
    config: MetadataConfig,
    request: Request<Body>,
) -> (StatusCode, HeaderMap, Vec<u8>) {
    send(app_with(transport, config), request).await
}

fn parse_url(request: &TmdbTransportRequest) -> Url {
    Url::parse(&request.url).expect("valid upstream url")
}

fn query_param(url: &Url, name: &str) -> Option<String> {
    url.query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

fn details_id(url: &Url) -> u64 {
    url.path_segments()
        .and_then(|mut segments| segments.nth(2))
        .and_then(|id| id.parse::<u64>().ok())
        .expect("movie id in details url")
}

fn search_json(results: Vec<Value>, total_results: u64) -> Value {
    json!({
        "page": 1,
        "results": results,
        "total_pages": 1,
        "total_results": total_results
    })
}

fn search_result(
    id: u64,
    title: &str,
    original_title: Option<&str>,
    release_date: Option<&str>,
) -> Value {
    let mut value = json!({ "id": id, "title": title });
    if let Some(original_title) = original_title {
        value["original_title"] = json!(original_title);
    }
    if let Some(release_date) = release_date {
        value["release_date"] = json!(release_date);
    }
    value
}

#[allow(clippy::too_many_arguments)]
fn details_json(
    id: u64,
    title: &str,
    release_date: &str,
    runtime: u32,
    tagline: &str,
    overview: &str,
    poster_path: Option<&str>,
    genres: &[(u16, &str)],
    crew: &[(&str, &str, &str)],
) -> Value {
    let genres: Vec<Value> = genres
        .iter()
        .map(|(genre_id, name)| json!({ "id": genre_id, "name": name }))
        .collect();
    let crew: Vec<Value> = crew
        .iter()
        .map(
            |(job, department, name)| json!({ "job": job, "department": department, "name": name }),
        )
        .collect();
    json!({
        "id": id,
        "title": title,
        "original_title": title,
        "release_date": release_date,
        "runtime": runtime,
        "genres": genres,
        "tagline": tagline,
        "overview": overview,
        "poster_path": poster_path,
        "credits": { "crew": crew }
    })
}

fn custom_watchlist(rows: &[(&str, &str, &str)]) -> Vec<u8> {
    let mut csv = String::from("Date,Name,Year,Letterboxd URI\n");
    for (name, year, uri) in rows {
        csv.push_str(&format!("2024-01-01,{name},{year},{uri}\n"));
    }
    csv.into_bytes()
}

fn enrich_request(watchlist: &[u8], options: Option<&str>) -> Request<Body> {
    let mut parts = vec![Part::file("watchlist.csv", watchlist)];
    if let Some(options) = options {
        parts.push(Part::options(options));
    }
    multipart_request("/api/v1/metadata/enrich", &parts)
}

fn valid_metadata_map() -> String {
    json!({
        "boxd:aa01": {
            "tmdb_id": 101,
            "runtime_minutes": 121,
            "genres": [{"id": 28, "name": "Action"}],
            "overview": "  Overview A  "
        },
        "boxd:bb02": {
            "tmdb_id": 102,
            "runtime_minutes": 95,
            "genres": [{"id": 35, "name": "Comedy"}]
        },
        "unknown:key": {
            "tmdb_id": 999,
            "runtime_minutes": 10,
            "genres": [{"id": 28, "name": "Action"}]
        }
    })
    .to_string()
}

#[tokio::test]
async fn enrich_exact_match_extracts_metadata() {
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(101, "First Light", None, Some("2001-02-03"))],
            1,
        )),
        TmdbEndpoint::Details => MockOutcome::Json(details_json(
            101,
            "First Light",
            "2001-02-03",
            121,
            "  Optional tagline  ",
            "  Optional overview  ",
            Some("/abc.jpg"),
            &[(878, "Science Fiction"), (28, "Action")],
            &[
                ("Producer", "Production", "Not Director"),
                ("Director", "Production", "Fallback Director"),
                ("Director", "Directing", "Jane Director"),
                ("Director", "Directing", "Second Director"),
            ],
        )),
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, headers, body) = send_with(transport.clone(), config(), request).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    assert_eq!(
        header_value(&headers, "cache-control").as_deref(),
        Some("no-store")
    );
    let parsed = json_body(&body);
    assert_eq!(parsed["total_candidates"], 1);
    assert_eq!(parsed["offset"], 0);
    assert_eq!(parsed["limit"], 1);
    assert_eq!(parsed["next_offset"], Value::Null);
    assert_eq!(parsed["max_films"], 250);
    assert_eq!(
        parsed["summary"],
        json!({"matched":1,"ambiguous":0,"year_mismatch":0,"unmatched":0,"error":0})
    );
    let film = &parsed["films"][0];
    assert_eq!(film["key"], "boxd:aa01");
    assert_eq!(film["title"], "First Light");
    assert_eq!(film["year"], 2001);
    assert_eq!(film["status"], "matched");
    let metadata = &film["metadata"];
    assert_eq!(metadata["tmdb_id"], 101);
    assert_eq!(metadata["runtime_minutes"], 121);
    assert_eq!(
        metadata["genres"],
        json!([{"id": 28, "name": "Action"}, {"id": 878, "name": "Science Fiction"}])
    );
    assert_eq!(metadata["director"], "Jane Director");
    assert_eq!(metadata["tagline"], "Optional tagline");
    assert_eq!(metadata["overview"], "Optional overview");
    assert_eq!(
        metadata["poster_url"],
        "https://image.tmdb.org/t/p/w500/abc.jpg"
    );
    assert_eq!(
        metadata["poster_thumb_url"],
        "https://image.tmdb.org/t/p/w342/abc.jpg"
    );
    assert!(metadata.get("synopsis").is_none());

    let calls = transport.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].endpoint, TmdbEndpoint::Search);
    assert_eq!(calls[1].endpoint, TmdbEndpoint::Details);
    let search_url = parse_url_from(&calls[0].url);
    assert_eq!(
        query_param(&search_url, "query").as_deref(),
        Some("first light")
    );
    assert_eq!(query_param(&search_url, "year").as_deref(), Some("2001"));
    assert_eq!(query_param(&search_url, "page").as_deref(), Some("1"));
    assert_eq!(
        query_param(&search_url, "include_adult").as_deref(),
        Some("false")
    );
    assert_eq!(
        query_param(&search_url, "language").as_deref(),
        Some("en-US")
    );
}

fn parse_url_from(raw: &str) -> Url {
    Url::parse(raw).expect("valid url")
}

#[tokio::test]
async fn enrich_keeps_nullable_optional_fields_and_ignores_invalid_poster() {
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(102, "First Light", None, Some("2001-02-03"))],
            1,
        )),
        TmdbEndpoint::Details => MockOutcome::Json(details_json(
            102,
            "First Light",
            "2001-02-03",
            0,
            "   ",
            "   ",
            Some("/../bad.jpg"),
            &[],
            &[],
        )),
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, body) = send_with(transport, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    let metadata = &parsed["films"][0]["metadata"];
    assert_eq!(parsed["films"][0]["status"], "matched");
    assert_eq!(metadata["tmdb_id"], 102);
    assert_eq!(metadata["runtime_minutes"], Value::Null);
    assert_eq!(metadata["genres"], json!([]));
    assert_eq!(metadata["director"], Value::Null);
    assert_eq!(metadata["tagline"], Value::Null);
    assert_eq!(metadata["overview"], Value::Null);
    assert_eq!(metadata["poster_url"], Value::Null);
    assert_eq!(metadata["poster_thumb_url"], Value::Null);
}

#[tokio::test]
async fn ambiguous_same_year_matches_do_not_fetch_details() {
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![
                search_result(1, "First Light", None, Some("2001-01-01")),
                search_result(2, "First Light", None, Some("2001-06-01")),
            ],
            2,
        )),
        TmdbEndpoint::Details => panic!("details must not be requested for ambiguous matches"),
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, body) = send_with(transport.clone(), config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["status"], "ambiguous");
    assert_eq!(parsed["films"][0]["metadata"], Value::Null);
    assert_eq!(parsed["summary"]["ambiguous"], 1);
    assert_eq!(transport.calls().len(), 1);
}

#[tokio::test]
async fn year_mismatch_retries_search_without_year() {
    let transport = MockTransport::new(|request| {
        if request.endpoint != TmdbEndpoint::Search {
            panic!("details must not be requested for year mismatch");
        }
        let url = parse_url(request);
        if query_param(&url, "year").is_some() {
            MockOutcome::Json(search_json(Vec::new(), 0))
        } else {
            MockOutcome::Json(search_json(
                vec![search_result(7, "First Light", None, Some("2002-01-01"))],
                1,
            ))
        }
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, body) = send_with(transport.clone(), config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["status"], "year_mismatch");
    assert_eq!(parsed["films"][0]["metadata"], Value::Null);
    assert_eq!(parsed["summary"]["year_mismatch"], 1);

    let calls = transport.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].endpoint, TmdbEndpoint::Search);
    assert_eq!(calls[1].endpoint, TmdbEndpoint::Search);
    let first = parse_url_from(&calls[0].url);
    let second = parse_url_from(&calls[1].url);
    assert_eq!(query_param(&first, "year").as_deref(), Some("2001"));
    assert!(query_param(&second, "year").is_none());
}

#[tokio::test]
async fn remake_retry_without_year_selects_unique_exact_year() {
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => {
            let url = parse_url(request);
            if query_param(&url, "year").is_some() {
                MockOutcome::Json(search_json(Vec::new(), 0))
            } else {
                MockOutcome::Json(search_json(
                    vec![
                        search_result(840, "Dune", None, Some("1984-12-14")),
                        search_result(438631, "Dune", None, Some("2021-09-15")),
                    ],
                    2,
                ))
            }
        }
        TmdbEndpoint::Details => {
            assert_eq!(details_id(&parse_url(request)), 438631);
            MockOutcome::Json(details_json(
                438631,
                "Dune",
                "2021-09-15",
                155,
                "",
                "",
                Some("/dune.jpg"),
                &[(878, "Science Fiction")],
                &[("Director", "Directing", "Denis Villeneuve")],
            ))
        }
    });
    let watchlist = custom_watchlist(&[("Dune", "2021", "https://boxd.it/rm01")]);
    let request = enrich_request(&watchlist, Some(r#"{"keys":["boxd:rm01"]}"#));
    let (status, _, body) = send_with(transport, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["status"], "matched");
    assert_eq!(parsed["films"][0]["metadata"]["tmdb_id"], 438631);
}

#[tokio::test]
async fn missing_year_requires_unique_exact_title_and_no_hidden_pages() {
    let watchlist = custom_watchlist(&[("Remake Title", "", "https://boxd.it/zy01")]);

    let unique = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(31, "Remake Title", None, Some("1984-01-01"))],
            1,
        )),
        TmdbEndpoint::Details => MockOutcome::Json(details_json(
            31,
            "Remake Title",
            "1984-01-01",
            95,
            "",
            "",
            None,
            &[(18, "Drama")],
            &[],
        )),
    });
    let request = enrich_request(&watchlist, Some(r#"{"keys":["boxd:zy01"]}"#));
    let (status, _, body) = send_with(unique.clone(), config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["key"], "boxd:zy01");
    assert_eq!(parsed["films"][0]["year"], Value::Null);
    assert_eq!(parsed["films"][0]["status"], "matched");
    let search_call = unique
        .calls()
        .into_iter()
        .find(|call| call.endpoint == TmdbEndpoint::Search)
        .expect("search call");
    assert!(query_param(&parse_url_from(&search_call.url), "year").is_none());

    let hidden_pages = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(31, "Remake Title", None, Some("1984-01-01"))],
            25,
        )),
        TmdbEndpoint::Details => panic!("details must not be requested with hidden pages"),
    });
    let request = enrich_request(&watchlist, Some(r#"{"keys":["boxd:zy01"]}"#));
    let (status, _, body) = send_with(hidden_pages, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["status"], "ambiguous");
    assert_eq!(parsed["films"][0]["metadata"], Value::Null);
}

#[tokio::test]
async fn unmatched_when_no_exact_title_matches() {
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(9, "Other Film", None, Some("2001-01-01"))],
            1,
        )),
        TmdbEndpoint::Details => panic!("details must not be requested for unmatched films"),
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, body) = send_with(transport.clone(), config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["status"], "unmatched");
    assert_eq!(parsed["summary"]["unmatched"], 1);
    assert_eq!(transport.calls().len(), 1);

    let empty = MockTransport::new(|_| MockOutcome::Json(search_json(Vec::new(), 0)));
    let watchlist = custom_watchlist(&[("No Such Film", "", "https://boxd.it/zy02")]);
    let request = enrich_request(&watchlist, Some(r#"{"keys":["boxd:zy02"]}"#));
    let (status, _, body) = send_with(empty, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["films"][0]["status"], "unmatched");
}

#[tokio::test]
async fn localized_original_title_matches_but_punctuation_differences_do_not() {
    let localized_watchlist = custom_watchlist(&[("Parasite", "2019", "https://boxd.it/zz01")]);
    let localized = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(
                21,
                "Gisaengchung",
                Some("Parasite"),
                Some("2019-05-30"),
            )],
            1,
        )),
        TmdbEndpoint::Details => {
            let mut details = details_json(
                21,
                "Gisaengchung",
                "2019-05-30",
                132,
                "",
                "",
                None,
                &[(35, "Comedy"), (18, "Drama")],
                &[("Director", "Directing", "Bong Joon-ho")],
            );
            details["original_title"] = json!("Parasite");
            MockOutcome::Json(details)
        }
    });
    let request = enrich_request(&localized_watchlist, Some(r#"{"keys":["boxd:zz01"]}"#));
    let (status, _, body) = send_with(localized, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["films"][0]["status"], "matched");

    let punctuation_watchlist = custom_watchlist(&[("Spider Man", "2002", "https://boxd.it/zz02")]);
    let punctuation = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(22, "Spider-Man", None, Some("2002-05-03"))],
            1,
        )),
        TmdbEndpoint::Details => panic!("punctuation differences must not match"),
    });
    let request = enrich_request(&punctuation_watchlist, Some(r#"{"keys":["boxd:zz02"]}"#));
    let (status, _, body) = send_with(punctuation, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["films"][0]["status"], "unmatched");
}

#[tokio::test]
async fn details_reverification_downgrades_title_and_year_mismatches() {
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => {
            let url = parse_url(request);
            let title = query_param(&url, "query").unwrap_or_default();
            if title == "first light" {
                MockOutcome::Json(search_json(
                    vec![search_result(901, "First Light", None, Some("2001-01-01"))],
                    1,
                ))
            } else {
                MockOutcome::Json(search_json(
                    vec![search_result(902, "Second Wind", None, Some("2002-01-01"))],
                    1,
                ))
            }
        }
        TmdbEndpoint::Details => {
            let id = details_id(&parse_url(request));
            if id == 901 {
                MockOutcome::Json(details_json(
                    901,
                    "First Light",
                    "2002-01-01",
                    90,
                    "",
                    "",
                    None,
                    &[],
                    &[],
                ))
            } else {
                MockOutcome::Json(details_json(
                    902,
                    "Different Film",
                    "2002-01-01",
                    90,
                    "",
                    "",
                    None,
                    &[],
                    &[],
                ))
            }
        }
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01","boxd:bb02"]}"#),
    );
    let (status, _, body) = send_with(transport, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["status"], "year_mismatch");
    assert_eq!(parsed["films"][1]["status"], "unmatched");
    assert_eq!(parsed["summary"]["year_mismatch"], 1);
    assert_eq!(parsed["summary"]["unmatched"], 1);
}

#[tokio::test]
async fn details_item_failure_yields_error_status_while_rest_complete() {
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => {
            let url = parse_url(request);
            let title = query_param(&url, "query").unwrap_or_default();
            if title == "first light" {
                MockOutcome::Json(search_json(
                    vec![search_result(101, "First Light", None, Some("2001-01-01"))],
                    1,
                ))
            } else {
                MockOutcome::Json(search_json(
                    vec![search_result(102, "Second Wind", None, Some("2002-01-01"))],
                    1,
                ))
            }
        }
        TmdbEndpoint::Details => {
            if details_id(&parse_url(request)) == 101 {
                MockOutcome::Status {
                    status: 404,
                    retry_after: None,
                }
            } else {
                MockOutcome::Json(details_json(
                    102,
                    "Second Wind",
                    "2002-01-01",
                    100,
                    "",
                    "",
                    None,
                    &[(35, "Comedy")],
                    &[],
                ))
            }
        }
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01","boxd:bb02"]}"#),
    );
    let (status, _, body) = send_with(transport, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["status"], "error");
    assert_eq!(parsed["films"][0]["metadata"], Value::Null);
    assert_eq!(parsed["films"][1]["status"], "matched");
    assert_eq!(parsed["summary"]["error"], 1);
    assert_eq!(parsed["summary"]["matched"], 1);
}

#[tokio::test]
async fn details_timeout_is_per_item_error() {
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(101, "First Light", None, Some("2001-01-01"))],
            1,
        )),
        TmdbEndpoint::Details => MockOutcome::Delayed(
            Duration::from_millis(300),
            details_json(101, "First Light", "2001-01-01", 90, "", "", None, &[], &[]),
        ),
    });
    let mut fast_timeout = config();
    fast_timeout.upstream_timeout = Duration::from_millis(40);
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, body) = send_with(transport, fast_timeout, request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["status"], "error");
    assert_eq!(parsed["summary"]["error"], 1);
}

#[tokio::test]
async fn upstream_auth_server_and_connectivity_errors_map_to_503() {
    let scenarios = [
        MockOutcome::Status {
            status: 401,
            retry_after: None,
        },
        MockOutcome::Status {
            status: 403,
            retry_after: None,
        },
        MockOutcome::Status {
            status: 500,
            retry_after: None,
        },
        MockOutcome::Status {
            status: 503,
            retry_after: None,
        },
        MockOutcome::Error(TmdbTransportError::Connect),
    ];
    for outcome in scenarios {
        let outcome_for_call = outcome.clone();
        let transport = MockTransport::new(move |_| outcome_for_call.clone());
        let request = enrich_request(
            &fixture("valid_small.csv"),
            Some(r#"{"keys":["boxd:aa01"]}"#),
        );
        let (status, headers, body) = send_with(transport, config(), request).await;
        assert_error(
            status,
            &headers,
            &body,
            StatusCode::SERVICE_UNAVAILABLE,
            "METADATA_UNAVAILABLE",
        );
        let rendered = text(&body);
        assert!(!rendered.contains("First Light"));
        assert!(!rendered.contains("boxd:aa01"));
        assert!(!rendered.contains("test-token"));
    }

    let details_500 = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(101, "First Light", None, Some("2001-01-01"))],
            1,
        )),
        TmdbEndpoint::Details => MockOutcome::Status {
            status: 500,
            retry_after: None,
        },
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, headers, body) = send_with(details_500, config(), request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::SERVICE_UNAVAILABLE,
        "METADATA_UNAVAILABLE",
    );
}

#[tokio::test]
async fn upstream_rate_limit_maps_to_429_with_retry_after() {
    let transport = MockTransport::new(|_| MockOutcome::Status {
        status: 429,
        retry_after: Some(7),
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, headers, body) = send_with(transport.clone(), config(), request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::TOO_MANY_REQUESTS,
        "RATE_LIMITED",
    );
    assert_eq!(header_value(&headers, "retry-after").as_deref(), Some("7"));
    let rendered = text(&body);
    assert!(!rendered.contains("First Light"));
    assert!(!rendered.contains("test-token"));
    assert_eq!(transport.calls().len(), 1);
}

#[tokio::test]
async fn upstream_timeout_maps_to_504() {
    let transport = MockTransport::new(|_| {
        MockOutcome::Delayed(
            Duration::from_millis(300),
            search_json(
                vec![search_result(101, "First Light", None, Some("2001-01-01"))],
                1,
            ),
        )
    });
    let mut fast_timeout = config();
    fast_timeout.upstream_timeout = Duration::from_millis(40);
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, headers, body) = send_with(transport, fast_timeout, request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::GATEWAY_TIMEOUT,
        "UPSTREAM_TIMEOUT",
    );
    let rendered = text(&body);
    assert!(!rendered.contains("First Light"));
    assert!(!rendered.contains("test-token"));
}

#[tokio::test]
async fn oversized_upstream_body_is_rejected_before_utf8_conversion() {
    let search_oversized = MockTransport::new(|_| MockOutcome::RawBody {
        status: 200,
        body: vec![b' '; MAX_TMDB_RESPONSE_BYTES + 1],
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, headers, body) = send_with(search_oversized, config(), request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::SERVICE_UNAVAILABLE,
        "METADATA_UNAVAILABLE",
    );

    let details_oversized = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(101, "First Light", None, Some("2001-01-01"))],
            1,
        )),
        TmdbEndpoint::Details => MockOutcome::RawBody {
            status: 200,
            body: vec![b' '; MAX_TMDB_RESPONSE_BYTES + 1],
        },
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, body) = send_with(details_oversized, config(), request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["films"][0]["status"], "error");
}

#[tokio::test]
async fn metadata_disabled_returns_503() {
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::SERVICE_UNAVAILABLE,
        "METADATA_UNAVAILABLE",
    );
}

struct CaptureWriter(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for CaptureWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().expect("capture lock").extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn enrich_logs_only_static_fields_and_never_titles_keys_tokens_or_urls() {
    let captured = Arc::new(Mutex::new(Vec::<u8>::new()));
    let writer_capture = Arc::clone(&captured);
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::new("toolboxd_api=trace"))
        .with_ansi(false)
        .with_writer(move || CaptureWriter(Arc::clone(&writer_capture)))
        .finish();
    let _ = tracing::subscriber::set_global_default(subscriber);
    tracing::callsite::rebuild_interest_cache();

    let success = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(101, "First Light", None, Some("2001-02-03"))],
            1,
        )),
        TmdbEndpoint::Details => MockOutcome::Json(details_json(
            101,
            "First Light",
            "2001-02-03",
            121,
            "Optional tagline",
            "Optional overview",
            Some("/abc.jpg"),
            &[(28, "Action")],
            &[("Director", "Directing", "Jane Director")],
        )),
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, _) = send_with(success, config(), request).await;
    assert_eq!(status, StatusCode::OK);

    let failure = MockTransport::new(|_| MockOutcome::Status {
        status: 401,
        retry_after: None,
    });
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, _) = send_with(failure, config(), request).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);

    let item_success = MockTransport::new(|_| MockOutcome::Json(search_json(vec![], 0)));
    let request = multipart_request(
        "/api/v1/metadata/enrich",
        &[Part::options(
            r#"{"items":[{"key":"boxd:groupsecret","title":"Group Secret Title"}]}"#,
        )],
    );
    let (status, _, _) = send_with(item_success, config(), request).await;
    assert_eq!(status, StatusCode::OK);

    let invalid_transport =
        MockTransport::new(|_| panic!("invalid options must not reach upstream"));
    let too_many_keys = json!({
        "keys": (0..11).map(|index| format!("secret-key-{index}")).collect::<Vec<_>>()
    })
    .to_string();
    let request = enrich_request(&fixture("valid_small.csv"), Some(&too_many_keys));
    let (status, _, _) = send_with(invalid_transport, config(), request).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"keys":["boxd:aa01"]}"#),
    );
    let (status, _, _) = call_default(request).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);

    let rendered =
        String::from_utf8(captured.lock().expect("capture lock").clone()).expect("logs are utf8");
    assert!(rendered.contains("api.request"), "logs: {rendered}");
    assert!(
        rendered.matches("metadata.enrich").count() >= 5,
        "logs: {rendered}"
    );
    for forbidden in [
        "First Light",
        "boxd:aa01",
        "watchlist.csv",
        "test-token",
        "api.themoviedb.org",
        "secret-key-",
        "Group Secret Title",
        "boxd:groupsecret",
        "Optional overview",
    ] {
        assert!(
            !rendered.contains(forbidden),
            "log leaked {forbidden}: {rendered}"
        );
    }
}

#[tokio::test]
async fn invalid_enrich_options_never_reach_upstream_or_echo_values() {
    let transport = MockTransport::new(|_| panic!("invalid options must not call upstream"));
    let too_many_keys = json!({
        "keys": (0..11).map(|index| format!("k{index}")).collect::<Vec<_>>()
    })
    .to_string();
    let options_cases = [
        "{}".to_owned(),
        r#"{"keys":["boxd:aa01"],"filters":{}}"#.to_owned(),
        r#"{"filters":{"runtime_from":90}}"#.to_owned(),
        r#"{"filters":{"genres":[28]}}"#.to_owned(),
        r#"{"filters":{},"limit":0}"#.to_owned(),
        r#"{"keys":["boxd:missing"]}"#.to_owned(),
        too_many_keys,
        "{not-json}".to_owned(),
    ];
    for options in options_cases {
        let request = enrich_request(&fixture("valid_small.csv"), Some(&options));
        let (status, headers, body) = send_with(transport.clone(), config(), request).await;
        assert_error(
            status,
            &headers,
            &body,
            StatusCode::BAD_REQUEST,
            "INVALID_OPTIONS",
        );
        let rendered = text(&body);
        assert!(!rendered.contains("boxd:missing"));
        assert!(!rendered.contains("boxd:aa01"));
        assert!(!rendered.contains("First Light"));
        assert!(!rendered.contains("test-token"));
    }
    assert!(transport.calls().is_empty());
}

#[tokio::test]
async fn enrich_filters_mode_paginates_candidates_deterministically() {
    let transport = MockTransport::new(|_| {
        MockOutcome::Json(search_json(
            vec![search_result(9, "Different Film", None, Some("2001-01-01"))],
            1,
        ))
    });
    let config = config_with(5, 2, 2);

    let first_request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"filters":{"year_from":2001,"year_to":2004},"offset":0,"limit":10}"#),
    );
    let (status, _, body) = send_with(transport.clone(), config.clone(), first_request).await;
    assert_eq!(status, StatusCode::OK);
    let first = json_body(&body);
    assert_eq!(first["total_candidates"], 4);
    assert_eq!(first["offset"], 0);
    assert_eq!(first["limit"], 2);
    assert_eq!(first["next_offset"], 2);
    assert_eq!(first["max_films"], 5);
    assert_eq!(first["films"][0]["key"], "boxd:aa01");
    assert_eq!(first["films"][1]["key"], "boxd:bb02");
    assert_eq!(first["films"][0]["status"], "unmatched");
    assert_eq!(first["summary"]["unmatched"], 2);

    let second_request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"filters":{"year_from":2001,"year_to":2004},"offset":2,"limit":2}"#),
    );
    let (status, _, body) = send_with(transport.clone(), config.clone(), second_request).await;
    assert_eq!(status, StatusCode::OK);
    let second = json_body(&body);
    assert_eq!(second["offset"], 2);
    assert_eq!(second["next_offset"], Value::Null);
    assert_eq!(second["films"][0]["key"], "boxd:cc03");
    assert_eq!(second["films"][1]["key"], "boxd:dd04");
    assert_eq!(second["summary"]["unmatched"], 2);
    assert_eq!(transport.calls().len(), 4);

    let past_end = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"filters":{"year_from":2001,"year_to":2004},"offset":99}"#),
    );
    let (status, _, body) = send_with(transport.clone(), config, past_end).await;
    assert_eq!(status, StatusCode::OK);
    let empty = json_body(&body);
    assert_eq!(empty["total_candidates"], 4);
    assert_eq!(empty["offset"], 99);
    assert_eq!(empty["next_offset"], Value::Null);
    assert_eq!(empty["films"], json!([]));
    assert_eq!(
        empty["summary"],
        json!({"matched":0,"ambiguous":0,"year_mismatch":0,"unmatched":0,"error":0})
    );
    assert_eq!(transport.calls().len(), 4);
}

#[tokio::test]
async fn enrich_filters_mode_enforces_max_films_before_upstream_calls() {
    let transport = MockTransport::new(|_| panic!("limit check must happen before upstream"));
    let request = enrich_request(
        &fixture("valid_small.csv"),
        Some(r#"{"filters":{"year_from":2001,"year_to":2004}}"#),
    );
    let (status, headers, body) = send_with(transport.clone(), config_with(3, 2, 2), request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::UNPROCESSABLE_ENTITY,
        "METADATA_LIMIT_EXCEEDED",
    );
    let parsed = json_body(&body);
    assert_eq!(
        parsed["error"]["details"],
        json!(["limit=3", "candidates=4"])
    );
    let rendered = text(&body);
    assert!(!rendered.contains("First Light"));
    assert!(!rendered.contains("boxd:"));
    assert!(transport.calls().is_empty());
}

#[tokio::test]
async fn enrich_items_mode_pages_without_a_watchlist() {
    let transport = MockTransport::new(|_| MockOutcome::Json(search_json(vec![], 0)));
    let config = config_with(5, 2, 2);
    let first_request = multipart_request(
        "/api/v1/metadata/enrich",
        &[Part::options(
            r#"{"items":[{"key":"boxd:aa01","title":"First Light"},{"key":"boxd:bb02","title":"Second Wind"},{"key":"boxd:cc03","title":"Third Coast"}],"offset":0,"limit":9}"#,
        )],
    );
    let (status, headers, body) = send_with(transport.clone(), config.clone(), first_request).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    let first = json_body(&body);
    assert_eq!(first["total_candidates"], 3);
    assert_eq!(first["offset"], 0);
    assert_eq!(first["limit"], 2);
    assert_eq!(first["next_offset"], 2);
    assert_eq!(first["max_films"], 5);
    assert_eq!(first["films"][0]["key"], "boxd:aa01");
    assert_eq!(first["films"][1]["key"], "boxd:bb02");
    assert_eq!(first["films"][0]["status"], "unmatched");
    assert_eq!(first["summary"]["unmatched"], 2);
    assert_eq!(transport.calls().len(), 2);

    let second_request = multipart_request(
        "/api/v1/metadata/enrich",
        &[Part::options(
            r#"{"items":[{"key":"boxd:aa01","title":"First Light"},{"key":"boxd:bb02","title":"Second Wind"},{"key":"boxd:cc03","title":"Third Coast"}],"offset":2,"limit":2}"#,
        )],
    );
    let (status, _, body) = send_with(transport.clone(), config, second_request).await;
    assert_eq!(status, StatusCode::OK);
    let second = json_body(&body);
    assert_eq!(second["offset"], 2);
    assert_eq!(second["next_offset"], Value::Null);
    assert_eq!(second["films"][0]["key"], "boxd:cc03");
    assert_eq!(second["summary"]["unmatched"], 1);
    assert_eq!(transport.calls().len(), 3);
}

#[tokio::test]
async fn enrich_items_mode_validates_modes_items_and_caps() {
    let transport = MockTransport::new(|_| panic!("invalid options must not reach upstream"));
    let cases = [
        (
            vec![
                Part::file("watchlist.csv", &fixture("valid_small.csv")),
                Part::options(r#"{"items":[{"key":"boxd:aa01","title":"First Light"}]}"#),
            ],
            "INVALID_OPTIONS",
            StatusCode::BAD_REQUEST,
        ),
        (
            vec![Part::options(
                r#"{"keys":["boxd:aa01"],"items":[{"key":"boxd:aa01","title":"First Light"}]}"#,
            )],
            "INVALID_OPTIONS",
            StatusCode::BAD_REQUEST,
        ),
        (
            vec![Part::options(
                r#"{"filters":{},"items":[{"key":"boxd:aa01","title":"First Light"}]}"#,
            )],
            "INVALID_OPTIONS",
            StatusCode::BAD_REQUEST,
        ),
        (
            vec![Part::options(r#"{"items":[]}"#)],
            "INVALID_OPTIONS",
            StatusCode::BAD_REQUEST,
        ),
        (
            vec![Part::options(
                r#"{"items":[{"key":"boxd:aa01","title":"First Light"},{"key":"boxd:aa01","title":"Second Wind"}]}"#,
            )],
            "INVALID_OPTIONS",
            StatusCode::BAD_REQUEST,
        ),
        (
            vec![Part::options(
                r#"{"items":[{"key":"boxd:aa01","title":"   "}]}"#,
            )],
            "INVALID_OPTIONS",
            StatusCode::BAD_REQUEST,
        ),
        (
            vec![Part::options(
                r#"{"items":[{"key":"boxd:aa01","title":"First Light","year":10000}]}"#,
            )],
            "INVALID_OPTIONS",
            StatusCode::BAD_REQUEST,
        ),
        (
            vec![Part::options(&format!(
                r#"{{"items":[{{"key":"boxd:aa01","title":"{}"}}]}}"#,
                "x".repeat(201)
            ))],
            "INVALID_OPTIONS",
            StatusCode::BAD_REQUEST,
        ),
    ];
    for (parts, code, expected_status) in cases {
        let request = multipart_request("/api/v1/metadata/enrich", &parts);
        let (status, headers, body) =
            send_with(transport.clone(), config_with(5, 2, 2), request).await;
        assert_error(status, &headers, &body, expected_status, code);
    }
    assert!(transport.calls().is_empty());

    let limit_request = multipart_request(
        "/api/v1/metadata/enrich",
        &[Part::options(
            r#"{"items":[{"key":"k1","title":"A"},{"key":"k2","title":"B"},{"key":"k3","title":"C"}]}"#,
        )],
    );
    let (status, headers, body) =
        send_with(transport.clone(), config_with(2, 1, 1), limit_request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::UNPROCESSABLE_ENTITY,
        "METADATA_LIMIT_EXCEEDED",
    );
    assert_eq!(
        json_body(&body)["error"]["details"],
        json!(["limit=2", "candidates=3"])
    );
    assert!(transport.calls().is_empty());
}

#[tokio::test]
async fn enrich_items_mode_allows_bounded_options_above_default_options_cap() {
    let transport = MockTransport::new(|_| MockOutcome::Json(search_json(vec![], 0)));
    let items: Vec<Value> = (0..400)
        .map(|index| {
            json!({
                "key": format!("boxd:item{index:04}"),
                "title": format!("Synthetic Film Title {index:04}")
            })
        })
        .collect();
    let options = json!({"items": items, "offset": 0, "limit": 1}).to_string();
    assert!(options.len() > 16 * 1024);
    let request = multipart_request("/api/v1/metadata/enrich", &[Part::options(&options)]);
    let (status, _, body) = send_with(transport.clone(), config_with(400, 25, 4), request).await;
    assert_eq!(status, StatusCode::OK);
    let response = json_body(&body);
    assert_eq!(response["total_candidates"], 400);
    assert_eq!(response["limit"], 1);
    assert_eq!(response["next_offset"], 1);
    assert_eq!(response["films"][0]["key"], "boxd:item0000");
    assert_eq!(transport.calls().len(), 1);
}

#[tokio::test]
async fn enrich_dedupes_identical_title_year_lookups_per_request() {
    let watchlist = custom_watchlist(&[
        ("Same Film", "2001", "https://boxd.it/xx01"),
        ("Same Film", "2001", "https://boxd.it/xx02"),
    ]);
    let transport = MockTransport::new(|request| match request.endpoint {
        TmdbEndpoint::Search => MockOutcome::Json(search_json(
            vec![search_result(55, "Same Film", None, Some("2001-01-01"))],
            1,
        )),
        TmdbEndpoint::Details => MockOutcome::Json(details_json(
            55,
            "Same Film",
            "2001-01-01",
            100,
            "  Tag  ",
            "  Overview  ",
            None,
            &[(18, "Drama")],
            &[],
        )),
    });
    let request = enrich_request(&watchlist, Some(r#"{"keys":["boxd:xx02","boxd:xx01"]}"#));
    let (status, _, body) = send_with(transport.clone(), config(), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"][0]["key"], "boxd:xx02");
    assert_eq!(parsed["films"][1]["key"], "boxd:xx01");
    assert_eq!(parsed["films"][0]["status"], "matched");
    assert_eq!(parsed["films"][1]["status"], "matched");
    assert_eq!(
        parsed["films"][0]["metadata"]["tmdb_id"],
        parsed["films"][1]["metadata"]["tmdb_id"]
    );
    assert_eq!(parsed["summary"]["matched"], 2);
    let calls = transport.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(
        calls
            .iter()
            .filter(|call| call.endpoint == TmdbEndpoint::Search)
            .count(),
        1
    );
    assert_eq!(
        calls
            .iter()
            .filter(|call| call.endpoint == TmdbEndpoint::Details)
            .count(),
        1
    );
}

#[tokio::test]
async fn enrich_respects_bounded_concurrency() {
    let watchlist = custom_watchlist(&[
        ("Concurrent One", "2001", "https://boxd.it/cx01"),
        ("Concurrent Two", "2001", "https://boxd.it/cx02"),
        ("Concurrent Three", "2001", "https://boxd.it/cx03"),
        ("Concurrent Four", "2001", "https://boxd.it/cx04"),
        ("Concurrent Five", "2001", "https://boxd.it/cx05"),
        ("Concurrent Six", "2001", "https://boxd.it/cx06"),
    ]);
    let transport = MockTransport::new(|_| {
        MockOutcome::Delayed(
            Duration::from_millis(60),
            search_json(
                vec![search_result(9, "Different Film", None, Some("2001-01-01"))],
                1,
            ),
        )
    });
    let request = enrich_request(&watchlist, Some(r#"{"filters":{}}"#));
    let (status, _, body) = send_with(transport.clone(), config_with(250, 25, 2), request).await;
    assert_eq!(status, StatusCode::OK);
    let parsed = json_body(&body);
    assert_eq!(parsed["films"].as_array().map(Vec::len), Some(6));
    assert_eq!(parsed["summary"]["unmatched"], 6);
    assert_eq!(transport.calls().len(), 6);
    assert_eq!(transport.max_active(), 2);
}

#[tokio::test]
async fn enrich_rejects_metadata_field() {
    let transport = MockTransport::new(|_| panic!("unexpected upstream call"));
    let parts = [
        Part::file("watchlist.csv", &fixture("valid_small.csv")),
        Part::options(r#"{"keys":["boxd:aa01"]}"#),
        Part::metadata("{}"),
    ];
    let request = multipart_request("/api/v1/metadata/enrich", &parts);
    let (status, headers, body) = send_with(transport, config(), request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "UNEXPECTED_FIELD",
    );
}

#[tokio::test]
async fn capabilities_report_metadata_status_without_secrets() {
    let (status, headers, body) = call_default(get_request("/api/v1/capabilities")).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    let disabled = json_body(&body);
    assert_eq!(disabled["metadata"], json!({"enabled": false}));
    assert!(disabled.get("max_file_bytes").is_some());

    let transport = MockTransport::new(|_| panic!("capabilities must not call upstream"));
    let app = app_with(transport, config());
    let (status, _, body) = send(app, get_request("/api/v1/capabilities")).await;
    assert_eq!(status, StatusCode::OK);
    let enabled = json_body(&body);
    assert_eq!(
        enabled["metadata"],
        json!({
            "enabled": true,
            "max_films": 250,
            "batch_size": 25,
            "concurrency": 4,
            "upstream_timeout_seconds": 4
        })
    );
    assert!(!text(&body).contains("test-token"));
}

#[tokio::test]
async fn count_eligible_accepts_validated_metadata_map_and_rejects_without() {
    let options = r#"{"filters":{"runtime_from":100,"genres":[28]}}"#;
    let parts = [
        Part::file("watchlist.csv", &fixture("valid_small.csv")),
        Part::options(options),
        Part::metadata(&valid_metadata_map()),
    ];
    let request = multipart_request("/api/v1/watchlist/count-eligible", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    assert_eq!(json_body(&body), json!(1));

    let without_metadata = [
        Part::file("watchlist.csv", &fixture("valid_small.csv")),
        Part::options(options),
    ];
    let request = multipart_request("/api/v1/watchlist/count-eligible", &without_metadata);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "INVALID_OPTIONS",
    );

    for invalid in [
        "{not-json",
        r#"{"boxd:aa01":{"tmdb_id":1,"poster_url":"https://evil.example/x.jpg"}}"#,
        r#"{"boxd:aa01":{"tmdb_id":1,"runtime_minutes":0}}"#,
    ] {
        let parts = [
            Part::file("watchlist.csv", &fixture("valid_small.csv")),
            Part::metadata(invalid),
        ];
        let request = multipart_request("/api/v1/watchlist/count-eligible", &parts);
        let (status, headers, body) = call_default(request).await;
        assert_error(
            status,
            &headers,
            &body,
            StatusCode::BAD_REQUEST,
            "INVALID_OPTIONS",
        );
        assert!(!text(&body).contains("boxd:aa01"));
    }

    let parts = [
        Part::file("watchlist.csv", &fixture("valid_small.csv")),
        Part::metadata(&valid_metadata_map()),
    ];
    let request = multipart_request("/api/v1/watchlist/count-eligible", &parts);
    let (status, _, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body), json!(5));
}

#[tokio::test]
async fn random_picker_attaches_metadata_only_to_mapped_results() {
    let parts = [
        Part::file("watchlist.csv", &fixture("valid_small.csv")),
        Part::options(r#"{"sample_count":3,"seed":"123456789"}"#),
        Part::metadata(&valid_metadata_map()),
    ];
    let request = multipart_request("/api/v1/random-picker", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_content_type(&headers);
    let output = json_body(&body);
    assert_eq!(output["seed"], "123456789");
    assert_eq!(output["sample_count"], 3);
    assert_eq!(output["eligible_count"], 5);
    let results = output["results"].as_array().expect("results array");
    assert_eq!(results.len(), 3);
    for result in results {
        match result["title"].as_str().unwrap_or_default() {
            "First Light" => {
                assert_eq!(result["metadata"]["tmdb_id"], 101);
                assert_eq!(result["metadata"]["overview"], "Overview A");
            }
            "Second Wind" => assert_eq!(result["metadata"]["tmdb_id"], 102),
            "Fourth Estate" => assert!(result.get("metadata").is_none()),
            other => panic!("unexpected result title {other}"),
        }
    }
}

#[tokio::test]
async fn metadata_field_is_rejected_on_parse_and_group_and_oversized_is_413() {
    let parts = [
        Part::file("watchlist.csv", &fixture("valid_small.csv")),
        Part::metadata("{}"),
    ];
    let request = multipart_request("/api/v1/watchlist/parse", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "UNEXPECTED_FIELD",
    );

    let parts = [
        Part::file("group_alice.csv", &fixture("group_alice.csv")),
        Part::label("Alice"),
        Part::file("group_bob.csv", &fixture("group_bob.csv")),
        Part::label("Bob"),
        Part::metadata("{}"),
    ];
    let request = multipart_request("/api/v1/group-watchlist", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "UNEXPECTED_FIELD",
    );

    let oversized = " ".repeat(MAX_METADATA_BYTES + 1);
    let parts = [
        Part::file("watchlist.csv", &fixture("valid_small.csv")),
        Part::metadata(&oversized),
    ];
    let request = multipart_request("/api/v1/watchlist/count-eligible", &parts);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::PAYLOAD_TOO_LARGE,
        "REQUEST_TOO_LARGE",
    );
    assert!(!text(&body).contains("boxd:"));

    let duplicate = [
        Part::file("watchlist.csv", &fixture("valid_small.csv")),
        Part::metadata("{}"),
        Part::metadata("{}"),
    ];
    let request = multipart_request("/api/v1/watchlist/count-eligible", &duplicate);
    let (status, headers, body) = call_default(request).await;
    assert_error(
        status,
        &headers,
        &body,
        StatusCode::BAD_REQUEST,
        "UNEXPECTED_FIELD",
    );
}

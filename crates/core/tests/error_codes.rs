use toolboxd_core::{CoreError, CoreErrorBody};

#[test]
fn every_error_code_and_status_matches_the_contract() {
    let cases: Vec<(CoreError, &str, u16)> = vec![
        (
            CoreError::UnsupportedMediaType,
            "UNSUPPORTED_MEDIA_TYPE",
            415,
        ),
        (
            CoreError::InvalidMultipart(String::new()),
            "INVALID_MULTIPART",
            400,
        ),
        (
            CoreError::MissingRequiredField(String::new()),
            "MISSING_REQUIRED_FIELD",
            400,
        ),
        (
            CoreError::UnexpectedField(String::new()),
            "UNEXPECTED_FIELD",
            400,
        ),
        (
            CoreError::InvalidOptions(String::new()),
            "INVALID_OPTIONS",
            400,
        ),
        (CoreError::InvalidLabel(String::new()), "INVALID_LABEL", 400),
        (
            CoreError::DuplicateParticipantLabel(String::new()),
            "DUPLICATE_PARTICIPANT_LABEL",
            400,
        ),
        (
            CoreError::LabelCountMismatch {
                labels: 1,
                files: 2,
            },
            "LABEL_COUNT_MISMATCH",
            400,
        ),
        (
            CoreError::InsufficientParticipants { count: 1, min: 2 },
            "INSUFFICIENT_PARTICIPANTS",
            400,
        ),
        (
            CoreError::TooManyFiles { count: 11, max: 10 },
            "TOO_MANY_FILES",
            400,
        ),
        (CoreError::MalformedCsv(String::new()), "MALFORMED_CSV", 400),
        (CoreError::InvalidUtf8, "INVALID_UTF8", 400),
        (
            CoreError::InvalidHeader(String::new()),
            "INVALID_HEADER",
            400,
        ),
        (
            CoreError::MissingColumns("Year".to_owned()),
            "MISSING_COLUMNS",
            400,
        ),
        (
            CoreError::WrongExportType(String::new()),
            "WRONG_EXPORT_TYPE",
            400,
        ),
        (CoreError::EmptyWatchlist, "EMPTY_WATCHLIST", 400),
        (
            CoreError::RequestTooLarge { limit: 1 },
            "REQUEST_TOO_LARGE",
            413,
        ),
        (CoreError::FileTooLarge { limit: 1 }, "FILE_TOO_LARGE", 413),
        (CoreError::TooManyRows { limit: 1 }, "TOO_MANY_ROWS", 413),
        (CoreError::FieldTooLong { limit: 1 }, "FIELD_TOO_LONG", 400),
        (CoreError::NoValidFilms, "NO_VALID_FILMS", 422),
        (
            CoreError::InsufficientEligibleFilms {
                eligible: 0,
                requested: 1,
            },
            "INSUFFICIENT_ELIGIBLE_FILMS",
            422,
        ),
        (
            CoreError::ThresholdExceedsParticipants {
                threshold: 3,
                participants: 2,
            },
            "THRESHOLD_EXCEEDS_PARTICIPANTS",
            422,
        ),
        (
            CoreError::InternalError(String::new()),
            "INTERNAL_ERROR",
            500,
        ),
    ];

    for (error, code, status) in cases {
        assert_eq!(error.code(), code);
        assert_eq!(error.http_status(), status);
        let body = CoreErrorBody::from(&error);
        assert_eq!(body.error.code, code);
        assert_eq!(body.error.message, error.message());
    }
}

#[test]
fn error_envelope_serializes_with_code_message_details() {
    let body = CoreErrorBody::from(&CoreError::MissingColumns(
        "Year, Letterboxd URI".to_owned(),
    ));
    let json = serde_json::to_string(&body).unwrap();
    assert!(json.contains("\"error\""));
    assert!(json.contains("\"code\":\"MISSING_COLUMNS\""));
    assert!(json.contains("\"details\":[\"Year\",\"Letterboxd URI\"]"));
}

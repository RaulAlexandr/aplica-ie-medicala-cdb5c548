# T30 estimates v1

The `/api/estimates` endpoints are read-only and available to `clinic_manager` and `administrator` within their clinic. Dates are inclusive clinic-local calendar dates. Duration and operational delay accept a 1–366 day interval and optional clinic-local doctor/room filters; duration additionally accepts a service filter. Materials accepts a 1–90 day horizon (default seven days).

## Duration

The cohort key is the exact `procedure_catalog_id`; the response retains the procedure code and name snapshot. Observations require a completed performed procedure in a completed appointment, at least one closed `run` segment with stored seconds, and no manual-duration override marker. Pauses are never counted. Any open or unmeasured run makes that procedure unusable. The estimate is the median in seconds and is emitted only at n ≥ 3. A cold start returns `estimate: null`, `state: insufficient_data`; clients must show “Date insuficiente”, never zero.

The temporal evaluation sorts samples by appointment start and predicts each sample after the first three using the median of all earlier samples in that cohort. Its comparison baseline is the performed procedure's captured default duration. MAE uses seconds and only the same held-out observations. `evaluation.n=0` produces null errors, not a quality claim.

## Operational delay

The observable event is the first closed, measured `run` segment start for a completed performed procedure in a completed appointment, minus the appointment's persisted `starts_at`. One sample per appointment uses the earliest such start. This is an operational treatment-start deviation, not arrival delay. Early starts are negative. The estimate is the median in seconds for n ≥ 3; the zero-second scheduled-start baseline is evaluated on the same rolling-origin holdout as duration.

## Materials

The endpoint delegates demand, active recipe versions, reservations, expiring lot availability, unknown recipes, and shortages to T18 `_requirements`. Each line retains its item, unit, estimated quantity, availability, reservation, and shortage. The response is explicitly deterministic T18 and estimated rather than actual consumption; it is not a validated statistical forecast. Historical actual consumption remains available through T18 reporting and is not mixed into future requirements.

No scheduling, reservation, stock mutation, procurement, or rescheduling is performed. No AI/LLM provider or AI-COMMON dependency is used. Filters and data reads are clinic-scoped; other-clinic identifiers return 404.

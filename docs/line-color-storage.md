# Line color processing and client storage

Raw GTFS, HRDF, NeTEx, PDFs and comparison images must be processed by GitHub Actions, never by the mobile client. Keep raw downloads temporary and evidence in Actions artifacts. Do not publish raw archives to GitHub Pages.

Publish only a compact versioned JSON catalog of validated colors, keyed by year, operator, mode and line (SLNID where available). Preserve provenance in a separate evidence index. Do not replace validated entries with candidates. The client should cache the last successful catalog and use the catalog’s `defaultColors` (white background `#FFFFFF` and black text `#000000`) when neither a validated entry nor an applicable line-specific fallback can be resolved. This also covers a designation with multiple variants when the route ID is unavailable. Use HTTP compression where supported and conditional requests where available. Measure actual serialized and compressed sizes before deployment. Target <= 2 MB uncompressed for 10,000 records; this is a design target, not a measured result.

The app resolves current departures via the GTFS route ID or the OJP trip reference, which includes the timetable year. When neither ID is available, an operator, mode and line designation selects a palette only if the matching variants agree. The latest successful catalog is cached in the browser. Verified and estimated line-specific palettes are used as recorded. Unknown or ambiguous departures use white and black. All badges use the app’s shared typography and border.

Deploy catalog changes to the test app first. A production deployment requires separate approval.

# Wayfinding additions — 2026-10-29

Two newly uncovered behaviors now have separate implementation tickets: Protect uploads while startup recovery is pending, and Keep confirmed guest receipts stable across late callbacks. Source evidence: startup recovery is scheduled after listener binding in src/server/http.mjs around line 198; guest onSuccess unconditionally writes finalizing in src/client/guest.tsx around line 214, while receipt polling can already report completed.

Existing tickets now cover durable attempt replay and cancellation intent, incomplete creation recovery, fair background debt processing, separate sending/acknowledgment timing, negotiated chunk limits, and both private socket lifecycles. These belong to their existing behavioral slices, so no duplicate tickets were added.

Dependencies corrected: slow upload timing depends on consistent transfer limits; background recovery depends on late finalization, startup admission protection and stable guest terminal receipts. Local source tracing supports the new findings; their acceptance tests remain implementation work. No application changes or new runtime validation occurred during ticket authoring.

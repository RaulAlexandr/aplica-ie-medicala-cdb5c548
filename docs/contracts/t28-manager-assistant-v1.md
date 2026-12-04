# T28 manager assistant v1

The manager assistant is a read-only Romanian UI over the existing T24 report
contract. It accepts `indicator:<T24-key>` as its simulated intent. Period and
optional doctor, room, and site filters are submitted explicitly by the caller;
they are not inferred from free text. The provider receives only the question,
and its proposed indicator must exactly match the submitted key before the
server calls T24.

The server uses the authenticated user's clinic and the existing T24
`clinic_manager`/`administrator` authorization. It does not accept clinic, role,
SQL, or route fields, and strict input validation rejects additional fields.
T24 validates the selected indicator, period, and ownership of every filter,
then provides the value, definition, unit, timezone, applied filters, and
source-record link. Undefined values retain their T24 reason. Unsupported or
action requests return a clarification without running a report.

The deterministic simulator returns no numeric result. This interface makes no
claim of real AI; managers must verify results through the linked T24 records.

Provider output is revalidated; an exception or a malformed result yields a
clarification, never a report. Every clarification states that the assistant is
read-only and that changes are made from the existing pages with their own
permissions. Capabilities are the 15 T24 keys of `ai-simulated-v1.md`, for
example `indicator:appointments_total` or `indicator:receipts_net_by_method`.

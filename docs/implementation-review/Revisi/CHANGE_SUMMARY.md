# Cycle c5bea330 change summary

- Added an isolated Redis session service, TTL-backed opaque cookies and validated buyer identity on checkout and history. The local demo explicitly limits login IDs.
- Added a database-backed simulated payment result and explicit confirmation of the authenticated buyer's default delivery address. A new order, payment result, stock deduction and receipt share one transaction. Old receipts retain NULL for the new field.
- Added a disabled inline receipt candidate, authenticated workload accounting and additional one/two-backend, PostgreSQL, host and Nginx diagnostics.
- Added a disposable physical backup/WAL overlay, named-point restore, receipt replay with quarantine, and standby reseeding. Retained the logical dump procedure.
- Added versioned release HTML and a 28-entry static manifest. The active legacy bind-mounted entry files match their intake hashes.
- Updated revision Markdown and four editable architecture diagrams. See results/engineering-cycle-20261121-c5bea330 for current measurements and the local file-change inventory.

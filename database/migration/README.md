# Rebuild schema boundary

The legacy dump contains a single-item order model, legacy payment states and free-form user identities. The current init scripts provision a new PostgreSQL volume and preserve the eight product seed definitions. They do not migrate or reinterpret order or stock data in a legacy volume.

A migration must begin with a verified copy of a legacy dump in a separately authorized fixture. Map each buyer and delivery address explicitly, preserve transaction-time prices and payment evidence where available, and reconcile pending orders and the initial-stock equation before cutover. The transaction-time address, simulated payment method and canonical cart request hash cannot be recovered reliably from the legacy schema alone. Keep those records under their legacy contract until a mapping and reconciliation policy has been reviewed. The P4 recovery script restores the new schema from its own validated backup format.

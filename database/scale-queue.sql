CREATE TABLE scale_command (
  key uuid PRIMARY KEY,
  body jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('WAITING','PENDING','CONFIRMED','REJECTED','DEAD','EXPIRED')),
  joined timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires timestamptz NOT NULL DEFAULT clock_timestamp()+interval '45 seconds',
  enqueued timestamptz, finished timestamptz, started timestamptz,
  available timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0, result jsonb
);
CREATE INDEX scale_waiting ON scale_command(joined,key) WHERE state='WAITING';
CREATE INDEX scale_pending ON scale_command(available,enqueued) WHERE state='PENDING';
CREATE INDEX scale_admissions ON scale_command(enqueued) WHERE enqueued IS NOT NULL;
CREATE TABLE scale_worker_slot(id integer PRIMARY KEY);
INSERT INTO scale_worker_slot SELECT generate_series(1,64);


\getenv fixture_id SHARD_FIXTURE_ID
\getenv node_role SHARD_ROLE

CREATE SCHEMA fs_dist;
CREATE TABLE fs_dist.identity (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    fixture_id uuid NOT NULL,
    role text NOT NULL CHECK (role IN ('coordinator', 'a', 'b'))
);
INSERT INTO fs_dist.identity (fixture_id, role) VALUES (:'fixture_id', :'node_role');

CREATE TABLE fs_dist.branch_marker (
    key uuid PRIMARY KEY,
    request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) > 0)
);

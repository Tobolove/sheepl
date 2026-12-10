-- One-time links: the server keeps half of a link's key until the link is used or expires.
-- `half` is NULL once the link has been used or has expired; the row stays as a tombstone
-- for a while so the page can say "already used" instead of "does not exist".
CREATE TABLE links (
  id         TEXT    PRIMARY KEY,        -- 16 random bytes, base64url (22 characters)
  half       TEXT,                       -- key half B, base64url (22 characters), NULL when spent
  created_at INTEGER NOT NULL,           -- Unix time in milliseconds
  expires_at INTEGER NOT NULL,           -- Unix time in milliseconds
  used_at    INTEGER                     -- Unix time in milliseconds, NULL while unused
);

CREATE INDEX links_expires_at ON links (expires_at);

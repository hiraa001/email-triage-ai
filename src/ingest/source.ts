import type { IncomingEmail } from "../domain.js";

/**
 * Anything that can hand the app new emails. The folder source is built in;
 * other sources plug in by implementing this interface.
 */
export interface EmailSource {
  readonly name: string;
  fetchNew(): Promise<IncomingEmail[]>;
}

/**
 * Extension point: an IMAP mailbox.
 *
 * Not implemented in this project on purpose (no real mailbox credentials in
 * a demo). A real adapter would:
 *  1. connect with TLS using an app password or OAuth2 token from env vars
 *     (for example with the `imapflow` package);
 *  2. search the INBOX for UNSEEN messages, or messages with UID greater than
 *     the last UID it stored;
 *  3. download each message's raw source and turn it into IncomingEmail with
 *     `parseEml()` from ./folder.ts;
 *  4. mark processed messages with a flag or move them to a "Triaged" folder,
 *     so a restart never triages the same email twice (the database also
 *     de-duplicates on Message-ID).
 */
export interface ImapSourceOptions {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  /** App password or OAuth2 access token. Never hard-code it. */
  auth: { pass: string } | { accessToken: string };
  mailbox: string;
  /** Folder that processed messages are moved to. */
  processedMailbox?: string;
}

export type ImapSourceFactory = (options: ImapSourceOptions) => EmailSource;

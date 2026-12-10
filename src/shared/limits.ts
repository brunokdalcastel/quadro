/** Hard caps shared by UI, daemon and MCP. Every read of agent/terminal output is bounded. */
export const READ_CAP_BYTES = 64 * 1024;
/** Default cap of what the `quadro` MCP tools hand to a model; `maxBytes` raises it up to READ_CAP_BYTES. */
export const MODEL_READ_CAP_BYTES = 16 * 1024;
export const TERMINAL_RING_LINES = 5000;
export const TRANSCRIPT_MAX_ITEMS = 2000;
export const ITEM_TEXT_CAP = 64 * 1024;
export const WAIT_MAX_MS = 300_000;
/** Room for a message with MAX_TOTAL_IMAGES_BASE64 of images plus JSON overhead. */
export const WS_MAX_PAYLOAD = 32 * 1024 * 1024;

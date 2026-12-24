/** Structured errors shared by the CLI and the DSH adapter. */
export class AgentLinkError extends Error {
  /**
   * @param {string} code stable machine-readable error code
   * @param {string} message human-readable explanation
   * @param {Record<string, unknown>} [details] optional structured context
   */
  constructor(code, message, details) {
    super(message);
    this.name = 'AgentLinkError';
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }
}

export function usageError(message) {
  return new AgentLinkError('INVALID_USAGE', message);
}

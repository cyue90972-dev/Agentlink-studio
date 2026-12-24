/** Wire protocol contract shared by Studio and Hub (bumped when an incompatible change ships). */
export const PROTOCOL_VERSION = 1;
export const PROTOCOL_HEADER = 'x-agentlink-protocol';

export function protocolRequirement() {
  return `This Hub requires AgentLink protocol v${PROTOCOL_VERSION}. Update Studio and Hub to matching releases.`;
}

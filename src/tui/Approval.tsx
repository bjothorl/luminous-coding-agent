import React from "react";
import { Box, Text } from "ink";
import type { ApprovalKind, ApprovalRequest } from "../session/events.js";

function kindLabel(kind: ApprovalKind): string {
  if (kind === "shell") return "run: ";
  if (kind === "mcp") return "mcp call: ";
  return "write: ";
}

export function Approval({ request }: { request: ApprovalRequest }) {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1} marginX={1}>
      <Text color="yellow" bold>
        {"\u26A0"} approval needed {"\u00B7"} {request.agentId}
      </Text>
      <Text wrap="truncate-end">
        {kindLabel(request.kind)}
        <Text bold>{request.detail}</Text>
      </Text>
      <Text dimColor>
        [y] allow once {"\u00B7"} [n] deny (stops the run; then explain and steer)
      </Text>
    </Box>
  );
}

import React from "react";
import { Box, Text } from "ink";
import { formatTokens } from "../session/usage.js";

export interface StatusInfo {
  busy: boolean;
  tokens: number;
  baseURL: string;
  connected: boolean | undefined;
  dontCare: boolean;
  model: string;
}

export function StatusBar({ status }: { status: StatusInfo }) {
  return (
    <Box paddingX={1} justifyContent="space-between">
      <Text dimColor>
        {status.model} {"\u2502"} {"\u25B2"} {formatTokens(status.tokens)} tok {"\u2502"} {status.baseURL}{" "}
        {status.connected === undefined ? (
          <Text color="yellow">{"\u25CF"}</Text>
        ) : status.connected ? (
          <Text color="green">{"\u25CF"}</Text>
        ) : (
          <Text color="red">{"\u25CF"}</Text>
        )}
        {status.dontCare ? (
          <>
            {" "}
            {"\u2502"} <Text color="yellow">dontcare</Text>
          </>
        ) : null}
      </Text>
      <Text dimColor>
        {status.busy
          ? "esc to cancel"
          : "\u2191\u2193 scroll \u00B7 Ctrl+O tool I/O \u00B7 /help"}
      </Text>
    </Box>
  );
}

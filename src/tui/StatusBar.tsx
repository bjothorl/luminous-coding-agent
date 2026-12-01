import React from "react";
import { Box, Text } from "ink";
import { formatTokens } from "../session/usage.js";

export interface StatusInfo {
  input: number;
  output: number;
  context: number;
  baseURL: string;
  dontCare: boolean;
  model: string;
}

export function StatusBar({ status }: { status: StatusInfo }) {
  return (
    <Box paddingX={1} justifyContent="space-between">
      <Text dimColor>
        {status.model} {" "}{"\u2502"}{" "}{status.baseURL}{" "}
        {status.dontCare ? (
          <>
            {"\u2502"}{" "}
            <Text color="yellow">dontcare</Text>
          </>
        ) : null}
      </Text>
      <Text dimColor>
        {"\u25B2"}{" "}{formatTokens(status.input)}{" in "}
        {"\u2502"}{" "}
        {"\u25BC"}{" "}{formatTokens(status.output)}{" out "}
        {"\u2502"}{" "}
        {"\u25A3"}{" "}{status.context > 0 ? formatTokens(status.context) : "\u2014"}{" ctx"}
      </Text>
    </Box>
  );
}

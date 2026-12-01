import React from "react";
import { Box, Text } from "ink";
import { formatTokens } from "../session/usage.js";

export interface StatusInfo {
  input: number;
  output: number;
  context: number;
  dontCare: boolean;
}

export function StatusBar({ status }: { status: StatusInfo }) {
  return (
    <Box paddingX={1} justifyContent="center">
      <Text dimColor>
        {status.dontCare ? (
          <>
            <Text color="yellow">dontcare</Text>
            {" "}
            {"\u2502"}{" "}
          </>
        ) : null}
        {"\u25B2"}{" "}{formatTokens(status.input)}{" in "}
        {"\u2502"}{" "}
        {"\u25BC"}{" "}{formatTokens(status.output)}{" out "}
        {"\u2502"}{" "}
        {"\u25A3"}{" "}{status.context > 0 ? formatTokens(status.context) : "\u2014"}{" ctx"}
      </Text>
    </Box>
  );
}

#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { createPatzerClient } from './patzer.js';

const readOnly = { readOnlyHint: true };
const gameInput = z.strictObject({ game_id: z.int().positive().describe('Patzer game ID') });

async function result(data: Promise<unknown>) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify(await data) }] };
  } catch (error) {
    const text = error instanceof Error ? error.message : 'Patzer request failed.';
    return { isError: true, content: [{ type: 'text' as const, text }] };
  }
}

function createServer(patzer: ReturnType<typeof createPatzerClient>) {
  const server = new McpServer({ name: 'patzer', version: '1.0.0' });

  server.registerTool('list_games', {
    description: 'List recent games saved to the signed-in Patzer account.',
    inputSchema: z.strictObject({ limit: z.int().min(1).max(200).optional().describe('Maximum games to return. Defaults to 50.') }),
    annotations: readOnly,
  }, ({ limit }) => result(patzer.listGames(limit)));

  server.registerTool('get_game', {
    description: 'Get a saved game by ID, including its PGN and any current cached analysis.',
    inputSchema: gameInput,
    annotations: readOnly,
  }, ({ game_id }) => result(patzer.getGame(game_id)));

  server.registerTool('get_game_review', {
    description: 'Get the existing cached review for a saved game. A null review means none is available for the current profile settings.',
    inputSchema: gameInput,
    annotations: readOnly,
  }, ({ game_id }) => result(patzer.getGameReview(game_id)));

  return server;
}

try {
  const patzer = createPatzerClient(process.env);
  await serveStdio(() => createServer(patzer));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Patzer MCP failed to start.');
  process.exitCode = 1;
}

import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { configSchema, type AppConfig, type EnvSecrets } from './schema.js';

export function loadEnv(options?: { requireTelegram?: boolean }): EnvSecrets {
  dotenv.config();
  const requireTelegram = options?.requireTelegram ?? true;

  const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
  const telegramChatId = process.env.TELEGRAM_CHAT_ID?.trim() ?? '';
  const rawCallUser = process.env.CALLMEBOT_TELEGRAM_USER?.trim() ?? '';
  const callMeBotUser = rawCallUser.length > 0 ? rawCallUser : undefined;

  if (requireTelegram) {
    const missing: string[] = [];
    if (!telegramBotToken || telegramBotToken.includes('replace-with-botfather-token')) {
      missing.push('TELEGRAM_BOT_TOKEN');
    }
    if (!telegramChatId) {
      missing.push('TELEGRAM_CHAT_ID');
    }
    if (missing.length > 0) {
      throw new Error(
        `Missing required environment variable(s) in .env: ${missing.join(', ')}. Copy .env.example to .env and fill them in.`
      );
    }
  }

  return {
    telegramBotToken,
    telegramChatId,
    callMeBotUser,
  };
}

export function loadConfig(configPath = 'config.json'): AppConfig {
  const resolved = path.resolve(process.cwd(), configPath);
  const fallbackExample = path.resolve(process.cwd(), 'config.example.json');

  let targetPath = resolved;
  if (!fs.existsSync(targetPath)) {
    if (fs.existsSync(fallbackExample)) {
      throw new Error(
        `Config file not found at ${resolved}. Copy config.example.json to config.json and customize your locations & wishlist.`
      );
    }
    throw new Error(`Config file not found at ${resolved}.`);
  }

  const rawText = fs.readFileSync(targetPath, 'utf8');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${targetPath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const result = configSchema.safeParse(parsedJson);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid configuration in ${targetPath}:\n${details}`);
  }

  return result.data;
}

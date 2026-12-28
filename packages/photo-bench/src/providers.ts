import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import type { Config, ModelConfig } from './files.js'

export interface Answer {
  text: string
  refused: boolean
  tokensIn: number
  tokensOut: number
  usd: number
}

export type Ask = (jpeg: Buffer, signal: AbortSignal) => Promise<Answer>

const RETRY = { maxRetries: 4, timeout: 90_000 }

export const KEY_FOR = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  dashscope: 'DASHSCOPE_API_KEY',
} as const

/** The key this model still needs, or null when it is ready to run. */
export function missingKey(model: ModelConfig): string | null {
  if (process.env.OPENROUTER_API_KEY) return null
  const name = model.direct ? KEY_FOR[model.direct.via] : 'OPENROUTER_API_KEY'
  return process.env[name] ? null : name
}

export function createAsk(
  model: ModelConfig,
  config: Config,
  prompt: string,
  schema: Record<string, unknown>,
): Ask {
  const price = (tokensIn: number, tokensOut: number): number =>
    (tokensIn * model.usd_per_million.in + tokensOut * model.usd_per_million.out) / 1e6
  const openrouter = process.env.OPENROUTER_API_KEY

  const direct = openrouter ? undefined : model.direct

  if (direct?.via === 'anthropic') {
    const client = new Anthropic(RETRY)
    return async (jpeg, signal) => {
      const message = await client.messages.create(
        {
          model: direct.model,
          max_tokens: config.max_output_tokens,
          system: prompt,
          thinking: { type: model.thinking === 'off' ? 'disabled' : 'adaptive' },
          output_config: {
            effort: model.thinking === 'off' ? 'low' : model.thinking,
            format: { type: 'json_schema', schema },
          },
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: 'image/jpeg',
                    data: jpeg.toString('base64'),
                  },
                },
              ],
            },
          ],
        },
        { signal },
      )
      const { input_tokens: tokensIn, output_tokens: tokensOut } = message.usage
      return {
        text: message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
        refused: message.stop_reason === 'refusal',
        tokensIn,
        tokensOut,
        usd: price(tokensIn, tokensOut),
      }
    }
  }

  const via = direct?.via ?? 'openrouter'
  const client = new OpenAI({
    ...RETRY,
    ...(via === 'openrouter' && {
      apiKey: openrouter,
      baseURL: 'https://openrouter.ai/api/v1',
    }),
    ...(via === 'dashscope' && {
      apiKey: process.env.DASHSCOPE_API_KEY,
      baseURL:
        process.env.DASHSCOPE_BASE_URL || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    }),
  })
  const effort = model.thinking === 'off' ? 'none' : model.thinking
  // Each supplier spells "think this much" and "stop after N tokens" differently.
  const extras = {
    openrouter: {
      max_tokens: config.max_output_tokens,
      reasoning: { effort },
      provider: { ...config.openrouter_routing, ...model.openrouter_routing },
      usage: { include: true },
    },
    openai: { max_completion_tokens: config.max_output_tokens, reasoning_effort: effort },
    dashscope: {
      max_tokens: config.max_output_tokens,
      enable_thinking: model.thinking !== 'off',
    },
    anthropic: {},
  }[via]

  return async (jpeg, signal) => {
    const completion = await client.chat.completions.create(
      {
        model: direct?.model ?? model.openrouter,
        messages: [
          { role: 'system', content: prompt },
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` },
              },
            ],
          },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'photo', strict: true, schema },
        },
        ...extras,
      } as OpenAI.ChatCompletionCreateParamsNonStreaming,
      { signal },
    )
    // OpenRouter can report a supplier failure inside an HTTP 200.
    const failure = (completion as { error?: { message?: string } }).error
    if (failure) throw new Error(failure.message ?? 'Supplier error')
    const choice = completion.choices[0]
    if (!choice) throw new Error('The supplier returned no answer')
    const usage = completion.usage as (OpenAI.CompletionUsage & { cost?: number }) | undefined
    const tokensIn = usage?.prompt_tokens ?? 0
    const tokensOut = usage?.completion_tokens ?? 0
    return {
      text: choice.message.content ?? '',
      refused: Boolean(choice.message.refusal) || choice.finish_reason === 'content_filter',
      tokensIn,
      tokensOut,
      usd: usage?.cost || price(tokensIn, tokensOut),
    }
  }
}

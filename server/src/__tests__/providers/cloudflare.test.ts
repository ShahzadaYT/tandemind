import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CloudflareProvider } from '../../providers/cloudflare.js';

describe('CloudflareProvider', () => {
  let provider: CloudflareProvider;

  beforeEach(() => {
    provider = new CloudflareProvider();
  });

  it('should have correct platform and name', () => {
    expect(provider.platform).toBe('cloudflare');
    expect(provider.name).toBe('Cloudflare Workers AI');
  });

  it('should parse account_id:token key format', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: any = null;

    vi.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      capturedUrl = url as string;
      capturedHeaders = (init as any).headers;
      capturedBody = JSON.parse((init as any).body);
      return {
        ok: true,
        json: () => Promise.resolve({
          id: 'chatcmpl-cf',
          object: 'chat.completion',
          created: 123,
          model: '@cf/meta/llama-3.1-70b-instruct',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from CF!' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
        }),
      } as any;
    });

    const result = await provider.chatCompletion(
      'abc123:my-token-here',
      [{ role: 'user', content: 'Hi' }],
      '@cf/meta/llama-3.1-70b-instruct',
    );

    expect(capturedUrl).toContain('abc123');
    expect(capturedUrl).toContain('/ai/v1/chat/completions');
    expect(capturedHeaders['Authorization']).toBe('Bearer my-token-here');
    expect(capturedBody.model).toBe('@cf/meta/llama-3.1-70b-instruct');
    expect(result.choices[0].message.content).toBe('Hello from CF!');
  });


  describe('a step with tools, streamed because Cloudflare ends an unstreamed answer after 120 seconds', () => {
    const tools = [{ type: 'function', function: { name: 'write_file', parameters: {} } }] as any;
    const answer = (chunks: object[]) => vi.spyOn(global, 'fetch').mockImplementation(async (_u, init) => {
      expect(JSON.parse((init as any).body).stream).toBe(true);
      return new Response(chunks.map(c => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', ...c })}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200 });
    });
    const part = (delta: object, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
    const call = (index: number, more: object) => ({ tool_calls: [{ index, ...more }] });

    it('comes back whole: text, two calls and the usage', async () => {
      answer([
        part({ role: 'assistant', content: 'Wri' }), part({ content: 'ting.' }),
        part(call(0, { id: 'a', type: 'function', function: { name: 'write_file', arguments: '{"path":' } })), part(call(0, { function: { arguments: '"x"}' } })),
        part(call(1, { id: 'b', type: 'function', function: { name: 'write_file', arguments: '{}' } })), part({}, 'tool_calls'),
        { choices: [], usage: { prompt_tokens: 7, completion_tokens: 9, total_tokens: 16 } },
      ]);
      const r = await provider.chatCompletion('a:t', [{ role: 'user', content: 'Hi' }], '@cf/qwen/qwen3.8-27b', { tools });
      expect(r.choices[0]).toMatchObject({ finish_reason: 'tool_calls', message: { content: 'Writing.', tool_calls: [
        { id: 'a', function: { name: 'write_file', arguments: '{"path":"x"}' } }, { id: 'b', function: { name: 'write_file', arguments: '{}' } },
      ] } });
      expect(r.usage?.completion_tokens).toBe(9);
    });

    it('an answer that stops before its end is an error, not half a file', async () => {
      answer([part(call(0, { id: 'a', function: { name: 'write_file', arguments: '{"content":"half' } }))]);
      await expect(provider.chatCompletion('a:t', [{ role: 'user', content: 'Hi' }], '@cf/qwen/qwen3.8-27b', { tools })).rejects.toThrow();
    });
  });

  it('sends one system message, first: its Qwen models refuse any other', async () => {
    let body: any = null;
    vi.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      body = JSON.parse((init as any).body);
      return { ok: true, json: async () => ({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }) } as any;
    });
    await provider.chatCompletion('a:t', [
      { role: 'system', content: 'You are the agent.' }, { role: 'system', content: 'You take over from another model.' },
      { role: 'user', content: 'Hi' }, { role: 'system', content: 'Late note.' }, { role: 'assistant', content: 'Yes?' },
    ], '@cf/qwen/qwen3.8-27b');
    expect(body.messages).toEqual([
      { role: 'system', content: 'You are the agent.\n\nYou take over from another model.\n\nLate note.' },
      { role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Yes?' },
    ]);
  });

  it('preserves multimodal user image_url blocks', async () => {
    let capturedBody: any = null;

    vi.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      capturedBody = JSON.parse((init as any).body);
      return {
        ok: true,
        json: async () => ({
          choices: [{
            index: 0,
            message: { role: 'assistant', content: 'Image received' },
            finish_reason: 'stop',
          }],
        }),
      } as any;
    });

    const content = [
      { type: 'text', text: 'Describe this image' },
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,AA==' },
      },
    ];

    await provider.chatCompletion(
      'test-account:test-token',
      [{ role: 'user', content } as any],
      '@cf/qwen/qwen3.8-27b',
    );

    expect(capturedBody.messages[0].content).toEqual(content);
  });

  it('preserves image_url in streaming requests', async () => {
    let capturedBody: any = null;

    vi.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      capturedBody = JSON.parse((init as any).body);
      return {
        ok: false,
        status: 400,
        statusText: 'Mock stop',
        headers: new Headers(),
        json: async () => ({ error: { message: 'Mock stop' } }),
      } as any;
    });

    const content = [
      { type: 'text', text: 'Describe this image' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
    ];

    await expect(
      provider.streamChatCompletion(
        'test-account:test-token',
        [{ role: 'user', content } as any],
        '@cf/qwen/qwen3.8-27b',
      ).next()
    ).rejects.toThrow();

    expect(capturedBody.stream).toBe(true);
    expect(capturedBody.messages[0].content).toEqual(content);
  });

  it('should throw if key format is wrong', async () => {
    await expect(
      provider.chatCompletion('no-colon-here', [{ role: 'user', content: 'Hi' }], 'model')
    ).rejects.toThrow(/account_id:api_token/);
  });

  describe('validateKey', () => {
    it('validates via /user/tokens/verify when the token is user-scoped', async () => {
      const calls: string[] = [];
      vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
        calls.push(url as string);
        return {
          ok: true,
          status: 200,
          json: () => Promise.resolve({ success: true, result: { status: 'active' } }),
        } as any;
      });

      expect(await provider.validateKey('acc123:tok')).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toBe('https://api.cloudflare.com/client/v4/user/tokens/verify');
    });

    it('falls back to the account-scoped endpoint when /user 403s (#297)', async () => {
      const calls: string[] = [];
      vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
        calls.push(url as string);
        if ((url as string).includes('/user/tokens/verify')) {
          return { ok: false, status: 403, json: () => Promise.resolve({}) } as any;
        }
        return {
          ok: true,
          status: 200,
          json: () => Promise.resolve({ success: true, result: { status: 'active' } }),
        } as any;
      });

      expect(await provider.validateKey('acc123:tok')).toBe(true);
      expect(calls).toHaveLength(2);
      expect(calls[1]).toBe('https://api.cloudflare.com/client/v4/accounts/acc123/tokens/verify');
    });

    it('fails with the upstream reason when both scopes reject the token', async () => {
      vi.spyOn(global, 'fetch').mockImplementation(async () => {
        return {
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          json: () => Promise.resolve({ success: false, errors: [{ code: 9109, message: 'Invalid access token' }] }),
        } as any;
      });

      const result = await provider.validateKey('acc123:tok');
      expect(result).toMatchObject({ valid: false });
      expect((result as any).error).toContain('HTTP 403');
      expect((result as any).error).toContain('Invalid access token');
    });

    it('fails with the token status when the account scope reports an inactive token', async () => {
      vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
        if ((url as string).includes('/user/tokens/verify')) {
          return { ok: false, status: 403, json: () => Promise.resolve({}) } as any;
        }
        return {
          ok: true,
          status: 200,
          json: () => Promise.resolve({ success: true, result: { status: 'disabled' } }),
        } as any;
      });

      const result = await provider.validateKey('acc123:tok');
      expect(result).toMatchObject({ valid: false });
      expect((result as any).error).toContain('token status is "disabled"');
    });
  });

  it('should convert null assistant content to empty string (CF rejects null)', async () => {
    let capturedBody: any = null;
    vi.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      capturedBody = JSON.parse((init as any).body);
      return {
        ok: true,
        json: () => Promise.resolve({
          id: 'chatcmpl-cf',
          object: 'chat.completion',
          created: 123,
          model: '@cf/meta/llama-3.1-70b-instruct',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      } as any;
    });

    await provider.chatCompletion(
      'abc123:token',
      [
        { role: 'user', content: 'Weather?' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Karachi"}' },
          }],
        },
        { role: 'tool', tool_call_id: 'call_1', content: '{"temp":30}' },
      ],
      '@cf/meta/llama-3.1-70b-instruct',
    );

    expect(capturedBody.messages[1].content).toBe('');
    expect(capturedBody.messages[1].tool_calls).toHaveLength(1);
  });
});

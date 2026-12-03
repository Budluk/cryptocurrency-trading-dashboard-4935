import { test, expect, afterEach } from 'bun:test';
import { runAiDiagnostic } from './aiDiagnostic.ts';
import { __resetRouterState } from './aiRouter.ts';
const originalFetch = globalThis.fetch;
const env: Record<string,string> = { FREELLMAPI_URL:'https://unit.test', FREELLMAPI_KEY:'private-test-key', GROQ_API_KEY:'private-groq-key', OPENAI_API_KEY:'private-openai-key' };
(globalThis as unknown as { Deno: unknown }).Deno = { env: { get:(k:string)=>env[k] } };
afterEach(()=>{ globalThis.fetch=originalFetch; __resetRouterState(); });
const ok = ()=>new Response(JSON.stringify({choices:[{message:{content:'PRIVATE RESPONSE'}}]}));
test('reports FreeLLMAPI response without leaking payload or credentials', async()=>{
  globalThis.fetch = (async()=>ok()) as typeof fetch;
  const result=await runAiDiagnostic();
  expect(result.provider).toBe('freellmapi'); expect(result.success).toBe(true); expect(result.fallback).toBe(false);
  expect(JSON.stringify(result)).not.toContain('PRIVATE'); expect(JSON.stringify(result)).not.toContain('private-test-key');
});
test('reports actual Groq fallback after FreeLLMAPI fails',async()=>{
  globalThis.fetch=(async (url)=>String(url).includes('unit.test')?new Response('secret error',{status:401}):ok()) as typeof fetch;
  const result=await runAiDiagnostic(); expect(result.provider).toBe('groq'); expect(result.fallback).toBe(true);
  expect(result.attempts[0]).toEqual({provider:'freellmapi',outcome:'http_error',status:401}); expect(JSON.stringify(result)).not.toContain('secret error');
});
test('reports OpenAI fallback when first two fail',async()=>{
  globalThis.fetch=(async(url)=>String(url).includes('api.openai.com')?ok():new Response('',{status:401})) as typeof fetch;
  expect((await runAiDiagnostic()).provider).toBe('openai');
});
test('empty success response is not a reply',async()=>{
  globalThis.fetch=(async()=>new Response('{"choices":[]}')) as typeof fetch;
  expect((await runAiDiagnostic()).success).toBe(false);
});
test('all failures return no response and never call managed gateway',async()=>{
  const urls:string[]=[];
  globalThis.fetch=(async(url)=>{urls.push(String(url));return new Response('private',{status:401});}) as typeof fetch;
  const result=await runAiDiagnostic(); expect(result.success).toBe(false); expect(result.provider).toBeNull(); expect(urls).toHaveLength(3);
});

import { describe, expect, it } from 'vitest';
import {
  matchAiFindings, matchAiQuotes, mergeAiResults, mergeImageTiles, parseAiExtraction, planImageTiles,
  requestAiExtraction,
} from '../ai';
import { deriveStatusFromAi, hitRiskTier, matchesFilter } from '../audit';
import { BUILTIN_RULES } from '../rules';
import { buildDocFromText, matchRules } from '../matcher';
import { saveCachedAiResult } from '../aiCache';
import type { AiAssistResult, ImageItem } from '../types';

const clear = { readable: 'clear', overall: { conclusion: '合规', level: '无' }, findings: [], lines: [] };
const parse = (extra: object) => parseAiExtraction(JSON.stringify({ ...clear, ...extra }), 1000, 1000);

describe('长图与审图结论', () => {
  it('普通图不切片，纵横两种长图均覆盖两端，区间重叠、单块不压扁', () => {
    expect(planImageTiles(1800, 1800)).toEqual([{ x: 0, y: 0, w: 1800, h: 1800 }]);
    const tiles = planImageTiles(750, 10000);
    expect(tiles.length).toBeGreaterThan(1);
    expect(tiles[0].y).toBe(0);
    expect(tiles[tiles.length - 1].y + tiles[0].h).toBe(10000);
    tiles.forEach((t,i) => {
      expect(t.w).toBe(750);
      expect(t.h).toBeLessThanOrEqual(1280);
      if (i) expect(t.y).toBeLessThan(tiles[i-1].y + tiles[i-1].h);
    });
    expect(planImageTiles(10000, 750)).toEqual(tiles.map(t => ({ x:t.y, y:0, w:t.h, h:t.w })));
  });
  it('保留不同位置的相同文字，重叠段去重并取更高风险，回映原图位置', () => {
    const piece = (y: number, top: number, level: string) => {
      const box = [10, top, 700, top + 40];
      return { tile: { x: 0, y, w: 1000, h: 1000 }, parsed: parse({
        lines: [{ text: '示例', box }], findings: [{ quote: '示例', riskLevel: level, box }],
      }) };
    };
    const result = mergeImageTiles([piece(0, 910, '低'), piece(900, 10, '高'), piece(1800, 500, '红线')]);
    expect(result.quotes.map(q => q.bbox.y)).toEqual([910, 2300]);
    expect(result.findings.map(f => f.riskLevel)).toEqual(['redline','high']);
    expect(result.overall.level).toBe('redline');
  });
  it('存在不可读分段时整图不能通过，已发现的高风险仍生效', () => {
    const tiles = planImageTiles(750, 2200);
    const result = mergeImageTiles(tiles.map((tile,i) => ({ tile, parsed: parse({ readable: i ? 'unreadable' : 'clear' }) })));
    const ai: AiAssistResult = { ...result, status: 'ok' };
    expect(deriveStatusFromAi(ai, [])).toBe('suspected');
    expect(matchesFilter({ status: 'suspected', humanReview:'none' } as ImageItem, 'unreviewed')).toBe(true);
    expect(saveCachedAiResult('partial', ai)).toBe(false);
    expect(deriveStatusFromAi({ ...ai, overall: { level: 'high', conclusion: 'risky', summary: '' } }, [])).toBe('violation');
  });
  it('缺少必要证据或达到输出上限不能直接通过', () => {
    for (const parsed of [parse({ overall: null }), parse({ lines: null }),
      parse({ lines: Array.from({ length: 80 }, () => ({ text:'参数' })) }),
      parse({ findings: [{ quote:'' }] })]) {
      expect(deriveStatusFromAi({ status:'ok', ...parsed }, [])).toBe('suspected');
    }
    expect(deriveStatusFromAi({ status:'ok', ...parse({}) }, [])).toBe('passed');
  });
  it('即使返回完整 JSON，服务端 length 截断标志也阻止通过', async () => {
    const { parsed } = await requestAiExtraction('data:image/jpeg;base64,AA', {
      apiKey: 'fake', baseUrl: 'https://example.invalid', model: 'test', detail: 'original',
    }, [], { fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ finish_reason:'length', message: { content: JSON.stringify(clear) } }],
    })) });
    expect(parsed.truncated).toBe(true);
    expect(deriveStatusFromAi({ status:'ok', ...parsed }, [])).toBe('suspected');
  });
  it('普通参数、步骤和有条件表述不应触发对应禁词，真实承诺仍拦截', () => {
    const matches = (text: string) => matchRules(buildDocFromText(text), BUILTIN_RULES);
    for (const text of ['100W 快充','100元','10000mAh','第一步安装','不易鼓包']) {
      expect(deriveStatusFromAi(undefined, matches(text)), text).toBe('passed');
    }
    expect(deriveStatusFromAi(undefined, matches('便宜'))).toBe('suspected');
    for (const text of ['100% 防摔','销量第一','不鼓包']) {
      expect(deriveStatusFromAi(undefined, matches(text)), text).toBe('violation');
    }
  });
  it('AI 意见和合并命中按风险降序排列，灰度置底，同级顺序稳定，预览编号连续', () => {
    const parsed = parse({ findings: ['低','灰度','中','红线','高','中'].map((riskLevel, i) =>
      ({ riskLevel, quote: '样本' + i, box:[50,i*120,400,i*120+50] })),
      lines: [{ text:'销量第一', box:[10,850,800,930], confidence:99 }] });
    expect(parsed.findings.map(f => f.quote)).toEqual(['样本3','样本4','样本2','样本5','样本0','样本1']);
    const ai: AiAssistResult = { status: 'ok', ...parsed };
    const merged = mergeAiResults([], matchAiQuotes(ai,1000,1000,BUILTIN_RULES),
      matchAiFindings(ai.findings, [],1000,1000));
    expect(merged.map(hitRiskTier)).toEqual([4,3,3,2,2,1]);
    expect(merged.map(h => h.id)).toEqual(merged.map((_,i) => 'hit-' + (i+1)));
  });
});

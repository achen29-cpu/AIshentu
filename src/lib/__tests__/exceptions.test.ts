import { describe, expect, it } from 'vitest';
import type { Rule } from '../types';
import { BUILTIN_RULES } from '../rules';
import {
  EXCEPTION_NEGATION_PREFIXES,
  buildDocFromText,
  collectExemptionSpans,
  expandRegexPatternForNormalized,
  isSpanExempted,
  matchRules,
  normalizeText,
} from '../matcher';

function hitRuleIds(text: string, rules: Rule[] = BUILTIN_RULES): string[] {
  return matchRules(buildDocFromText(text), rules).flatMap((hit) => hit.ruleIds);
}

function hasHit(text: string, id: string, rules: Rule[] = BUILTIN_RULES): boolean {
  return hitRuleIds(text, rules).includes(id);
}

function custom(partial: Partial<Rule> & Pick<Rule, 'term' | 'mode'>): Rule {
  return {
    id: 'custom-1',
    term: partial.term,
    aliases: partial.aliases ?? [],
    exceptions: partial.exceptions ?? [],
    category: '测试',
    severity: partial.severity ?? 'medium',
    mode: partial.mode,
    description: '',
    enabled: true,
    source: 'custom',
  };
}

describe('合规豁免短语', () => {
  it('官方：官方正品 / 官方店铺 / 官方旗舰店 / 官方立减 / 官方PD认证 豁免', () => {
    for (const text of ['官方正品', '官方店铺', '官方旗舰店', '官方立减', '官方PD认证', '官方pd认证']) {
      expect(hasHit(text, 'builtin-120')).toBe(false);
    }
  });

  it('官方：官方推荐 / 官方认证 / 官方品质 仍命中', () => {
    for (const text of ['官方推荐', '官方认证', '官方品质', '官方旗舰']) {
      expect(hasHit(text, 'builtin-120')).toBe(true);
    }
  });

  it('官方：否定前缀「非官方正品」「并非官方正品」不豁免', () => {
    expect(hasHit('非官方正品', 'builtin-120')).toBe(true);
    expect(hasHit('并非官方正品', 'builtin-120')).toBe(true);
  });

  it('首选：图拉斯防摔首选 / 图拉斯17首选 / 图拉斯首选 豁免', () => {
    for (const text of ['图拉斯防摔首选', '图拉斯17首选', '图拉斯首选']) {
      expect(hasHit(text, 'builtin-54')).toBe(false);
    }
  });

  it('首选：17首选 / 行业首选 仍命中', () => {
    expect(hasHit('17首选', 'builtin-54')).toBe(true);
    expect(hasHit('行业首选', 'builtin-54')).toBe(true);
  });

  it('新国标：满足新国标测试要求（含电芯）豁免', () => {
    expect(hasHit('满足新国标测试要求', 'builtin-130')).toBe(false);
    expect(hasHit('满足新国标测试要求电芯', 'builtin-130')).toBe(false);
  });

  it('新国标：新国标电芯 / 符合新国标测试要求 / 不满足新国标测试要求 仍命中', () => {
    expect(hasHit('新国标电芯', 'builtin-130')).toBe(true);
    expect(hasHit('符合新国标测试要求', 'builtin-130')).toBe(true);
    expect(hasHit('不满足新国标测试要求', 'builtin-130')).toBe(true);
  });

  it('无感：无感支架 豁免；充电宝无感 仍命中', () => {
    expect(hasHit('无感支架', 'builtin-91')).toBe(false);
    expect(hasHit('充电宝无感', 'builtin-91')).toBe(true);
  });

  it('无感支架 同时含「无突起」时仍命中「无突起」', () => {
    const ids = hitRuleIds('无感支架 镜头无突起');
    expect(ids).not.toContain('builtin-91');
    expect(ids).toContain('builtin-92');
  });

  it('豁免只作用于配置了该豁免的规则，不影响同文本的其他规则', () => {
    const ids = hitRuleIds('官方正品 限时特惠');
    expect(ids).not.toContain('builtin-120');
    expect(ids).toContain('builtin-132');
  });

  it('collectExemptionSpans：否定前缀使该次出现失效', () => {
    const rule = BUILTIN_RULES.find((item) => item.id === 'builtin-120') as Rule;
    expect(collectExemptionSpans(rule, normalizeText('官方正品'))).toEqual([[0, 4]]);
    expect(collectExemptionSpans(rule, normalizeText('非官方正品'))).toEqual([]);
    expect(collectExemptionSpans(rule, normalizeText('官方推荐'))).toEqual([]);
  });

  it('isSpanExempted：命中区间完整落在豁免区间内才豁免', () => {
    expect(isSpanExempted([[2, 6]], 2, 4)).toBe(true);
    expect(isSpanExempted([[2, 6]], 3, 6)).toBe(true);
    expect(isSpanExempted([[2, 6]], 1, 4)).toBe(false);
    expect(isSpanExempted([[2, 6]], 4, 7)).toBe(false);
    expect(isSpanExempted([], 0, 2)).toBe(false);
    expect(isSpanExempted([[0, 4]], 0, 0)).toBe(false);
  });

  it('否定前缀集合包含 不 / 未 / 非 / 无 / 否 / 勿 / 别 / 没', () => {
    for (const ch of ['不', '未', '非', '无', '否', '勿', '别', '没']) {
      expect(EXCEPTION_NEGATION_PREFIXES.has(ch)).toBe(true);
    }
    expect(EXCEPTION_NEGATION_PREFIXES.size).toBe(8);
  });

  it('自定义规则豁免：* 通配 0-4 个归一化字符（非贪婪）', () => {
    const rule = custom({ term: '官方', mode: 'word', exceptions: ['官方*正品'] });
    expect(hasHit('官方正品', rule.id, [rule])).toBe(false);
    expect(hasHit('官方旗舰正品', rule.id, [rule])).toBe(false);
    expect(hasHit('官方旗舰店铺正品', rule.id, [rule])).toBe(false);
    // 间隔 5 个字符超过通配上限 → 不豁免
    expect(hasHit('官方旗舰店铺超正品', rule.id, [rule])).toBe(true);
  });

  it('自定义规则豁免：空串 / 纯 * 的豁免短语被忽略，不影响命中', () => {
    const rule = custom({ term: '官方', mode: 'word', exceptions: ['', '  ', '*', '**'] });
    expect(hasHit('官方正品', rule.id, [rule])).toBe(true);
  });

  it('自定义规则豁免：正则规则命中同样适用豁免', () => {
    const rule = custom({ term: '限时(优惠|特惠)', mode: 'regex', exceptions: ['限时特惠'] });
    expect(hasHit('限时特惠', rule.id, [rule])).toBe(false);
    expect(hasHit('限时优惠', rule.id, [rule])).toBe(true);
  });
});

describe('边界正则与误伤保护', () => {
  it('top：命中 top / TOP 标注；不误伤 laptop / stop', () => {
    expect(hasHit('top', 'builtin-57')).toBe(true);
    expect(hasHit('TOP 品质', 'builtin-57')).toBe(true);
    expect(hasHit('laptop', 'builtin-57')).toBe(false);
    expect(hasHit('stop', 'builtin-57')).toBe(false);
  });

  it('TOP1 / NO.1 命中 58；top10 不命中', () => {
    expect(hasHit('TOP1', 'builtin-58')).toBe(true);
    expect(hasHit('NO.1', 'builtin-58')).toBe(true);
    expect(hasHit('top1', 'builtin-58')).toBe(true);
    expect(hasHit('top10', 'builtin-58')).toBe(false);
    expect(hasHit('top10', 'builtin-57')).toBe(false);
  });

  it('APR 命中；April 不误伤', () => {
    expect(hasHit('APR', 'builtin-115')).toBe(true);
    expect(hasHit('APR认证', 'builtin-115')).toBe(true);
    expect(hasHit('April', 'builtin-115')).toBe(false);
    expect(hasHit('APRIL', 'builtin-115')).toBe(false);
  });

  it('「最」+形容词正则命中 最低价 / 最好 / 最强；不误伤 最近 / 最后', () => {
    expect(hasHit('全网最低价', 'builtin-59')).toBe(true);
    expect(hasHit('最好用', 'builtin-59')).toBe(true);
    expect(hasHit('最强续航', 'builtin-59')).toBe(true);
    expect(hasHit('最近上新', 'builtin-59')).toBe(false);
    expect(hasHit('最后一天', 'builtin-59')).toBe(false);
  });

  it('「秒」+动作正则命中 一秒识别 / 秒充；不误伤 秒杀', () => {
    expect(hasHit('一秒识别', 'builtin-60')).toBe(true);
    expect(hasHit('秒充', 'builtin-60')).toBe(true);
    expect(hasHit('秒贴', 'builtin-60')).toBe(true);
    expect(hasHit('秒杀', 'builtin-60')).toBe(false);
  });

  it('「不易伤机」不命中「不伤机」；「不伤机」「不伤手机」命中', () => {
    expect(hasHit('不易伤机', 'builtin-85')).toBe(false);
    expect(hasHit('不伤机', 'builtin-85')).toBe(true);
    expect(hasHit('不伤手机', 'builtin-85')).toBe(true);
  });

  it('「不易发黄」不命中「不发黄」；「不发黄」命中', () => {
    expect(hasHit('不易发黄', 'builtin-88')).toBe(false);
    expect(hasHit('不发黄', 'builtin-88')).toBe(true);
  });

  it('「美过裸机」不命中「强过裸机」；「强过裸机」命中', () => {
    expect(hasHit('美过裸机', 'builtin-103')).toBe(false);
    expect(hasHit('强过裸机', 'builtin-103')).toBe(true);
  });

  it('合规表述不误伤：硬核 / 闪充 / 专属 / 新3C认证 / 冰芯 / 可带上飞机', () => {
    for (const text of ['硬核品质', '闪充技术', '专属福利', '新3C认证', '冰芯技术', '可带上飞机']) {
      expect(hitRuleIds(text)).toEqual([]);
    }
  });

  it('expandRegexPatternForNormalized：同域翻译 o/i/l 与 [a-z]', () => {
    expect(expandRegexPatternForNormalized('(?<![a-z])top(?![a-z])')).toBe(
      '(?<![a-z10])t[o0]p(?![a-z10])',
    );
    expect(expandRegexPatternForNormalized('(?<![a-z])(top|no)1(?![a-z0-9])')).toBe(
      '(?<![a-z10])(t[o0]p|n[o0])1(?![a-z0-9])',
    );
    expect(expandRegexPatternForNormalized('(微信|vx|wx|v信)[a-z0-9]{5,}')).toBe(
      '(微信|vx|wx|v信)[a-z0-9]{5,}',
    );
    expect(expandRegexPatternForNormalized('\\d+w反馈')).toBe('\\d+w反馈');
    expect(expandRegexPatternForNormalized('1[3-9]\\d{9}')).toBe('1[3-9]\\d{9}');
  });
});

describe('新增规则典型命中', () => {
  it('极限夸大：天花板 / 极致 / 顶配 / 全球 / 领先 / 首创 / 首款 / 率先 / 开创 / 领创', () => {
    const pairs: Array<[string, string]> = [
      ['行业天花板', 'builtin-45'],
      ['极致体验', 'builtin-46'],
      ['顶配旗舰', 'builtin-48'],
      ['全球首发', 'builtin-56'],
      ['行业领先', 'builtin-49'],
      ['首创技术', 'builtin-52'],
      ['首款产品', 'builtin-53'],
      ['率先上市', 'builtin-55'],
      ['开创先河', 'builtin-50'],
      ['领创未来', 'builtin-51'],
      ['极速闪充', 'builtin-47'],
    ];
    for (const [text, id] of pairs) {
      expect(hasHit(text, id)).toBe(true);
    }
  });

  it('极限夸大：0卡顿 / 0划痕 / 无划痕 / 0容忍 / 0缝隙', () => {
    expect(hasHit('0卡顿', 'builtin-61')).toBe(true);
    expect(hasHit('0划痕', 'builtin-62')).toBe(true);
    expect(hasHit('无划痕', 'builtin-62')).toBe(true);
    expect(hasHit('0容忍', 'builtin-63')).toBe(true);
    expect(hasHit('0缝隙', 'builtin-64')).toBe(true);
    expect(hasHit('无缝隙', 'builtin-64')).toBe(true);
  });

  it('绝对承诺：无惧 / 不怕 / 永不 / 无忧 / 彻底 / 不沾指纹 / 跌落无损伤 / 任意场景不卡顿', () => {
    expect(hasHit('无惧跌落', 'builtin-65')).toBe(true);
    expect(hasHit('不怕摔', 'builtin-66')).toBe(true);
    expect(hasHit('永不发黄', 'builtin-67')).toBe(true);
    expect(hasHit('售后无忧', 'builtin-68')).toBe(true);
    expect(hasHit('彻底解决', 'builtin-69')).toBe(true);
    expect(hasHit('不沾指纹', 'builtin-73')).toBe(true);
    expect(hasHit('不粘指纹', 'builtin-73')).toBe(true);
    expect(hasHit('跌落无损伤', 'builtin-74')).toBe(true);
    expect(hasHit('跌落无损', 'builtin-74')).toBe(true);
    expect(hasHit('任意场景不卡顿', 'builtin-75')).toBe(true);
  });

  it('绝对承诺：全兼容 / 不降速 / 不晃动 / 不爆炸 / 不鼓包 / 边充边用不发烫 / 从源头解决热量', () => {
    expect(hasHit('全兼容', 'builtin-70')).toBe(true);
    expect(hasHit('不降速', 'builtin-71')).toBe(true);
    expect(hasHit('不晃动', 'builtin-72')).toBe(true);
    expect(hasHit('不爆炸', 'builtin-76')).toBe(true);
    expect(hasHit('不鼓包', 'builtin-77')).toBe(true);
    expect(hasHit('边充边用不发烫', 'builtin-78')).toBe(true);
    expect(hasHit('从源头解决热量', 'builtin-79')).toBe(true);
  });

  it('产品功效：冰感 / 冰爽 / 主动式降温 / 久用如新 / 不发黄 / 不伤电池健康', () => {
    expect(hasHit('冰感', 'builtin-81')).toBe(true);
    expect(hasHit('冰爽', 'builtin-82')).toBe(true);
    expect(hasHit('主动式降温', 'builtin-83')).toBe(true);
    expect(hasHit('久用如新', 'builtin-80')).toBe(true);
    expect(hasHit('不发黄', 'builtin-88')).toBe(true);
    expect(hasHit('不伤电池健康', 'builtin-84')).toBe(true);
    expect(hasHit('不损伤电池健康', 'builtin-84')).toBe(true);
  });

  it('产品功效：不会划伤 / 用到换手机 / 持续低温 / 无突起 / 防爆 / 护眼 / AR增透 / AR抗反射 / 无需托运', () => {
    expect(hasHit('不会划伤', 'builtin-87')).toBe(true);
    expect(hasHit('不划伤手机', 'builtin-87')).toBe(true);
    expect(hasHit('用到换手机', 'builtin-89')).toBe(true);
    expect(hasHit('持续低温', 'builtin-90')).toBe(true);
    expect(hasHit('无突起', 'builtin-92')).toBe(true);
    expect(hasHit('防爆', 'builtin-93')).toBe(true);
    expect(hasHit('护眼', 'builtin-94')).toBe(true);
    expect(hasHit('AR增透', 'builtin-95')).toBe(true);
    expect(hasHit('AR抗反射', 'builtin-96')).toBe(true);
    expect(hasHit('无需托运', 'builtin-98')).toBe(true);
  });

  it('产品功效：折叠手机壳防摔 / 折叠屏防摔', () => {
    expect(hasHit('折叠手机壳防摔', 'builtin-97')).toBe(true);
    expect(hasHit('折叠屏防摔', 'builtin-97')).toBe(true);
  });

  it('比较贬低：拉踩 / 吊打 / 碾压 / 完胜 / 超越原屏 / 远超同行', () => {
    expect(hasHit('拉踩竞品', 'builtin-99')).toBe(true);
    expect(hasHit('吊打同行', 'builtin-100')).toBe(true);
    expect(hasHit('碾压同类', 'builtin-101')).toBe(true);
    expect(hasHit('完胜竞品', 'builtin-102')).toBe(true);
    expect(hasHit('超越原屏', 'builtin-104')).toBe(true);
    expect(hasHit('远超同行', 'builtin-105')).toBe(true);
  });

  it('数据举证：缓解20%电池健康衰减 / 比国标低20度 / 400w反馈 / 充电5次 / 续航3小时 / 闪充10分钟续航3小时', () => {
    expect(hasHit('缓解20%电池健康衰减', 'builtin-106')).toBe(true);
    expect(hasHit('比国标低20度', 'builtin-107')).toBe(true);
    expect(hasHit('400w反馈', 'builtin-108')).toBe(true);
    expect(hasHit('充电5次', 'builtin-109')).toBe(true);
    expect(hasHit('可充8次', 'builtin-109')).toBe(true);
    expect(hasHit('续航3小时', 'builtin-110')).toBe(true);
    expect(hasHit('闪充10分钟续航3小时', 'builtin-111')).toBe(true);
  });

  it('资质荣誉：CCTV / 央视 / 中央电视台 / 沙利文 / 弗若斯特沙利文 / 中国质量中心 / 独家 / 军工级 / 军工防摔', () => {
    expect(hasHit('CCTV展播', 'builtin-112')).toBe(true);
    expect(hasHit('央视推荐', 'builtin-113')).toBe(true);
    expect(hasHit('中央电视台', 'builtin-113')).toBe(true);
    expect(hasHit('沙利文认证', 'builtin-114')).toBe(true);
    expect(hasHit('弗若斯特沙利文', 'builtin-114')).toBe(true);
    expect(hasHit('中国质量中心', 'builtin-116')).toBe(true);
    expect(hasHit('独家专利', 'builtin-117')).toBe(true);
    expect(hasHit('军工级', 'builtin-118')).toBe(true);
    expect(hasHit('军工防摔', 'builtin-119')).toBe(true);
  });

  it('品牌混淆：原配 / 官配 / 苹果同款 / 苹果同源 / 大厂同源 / 同源工艺 / 同源材质 / 同源方案 / 苹果PD认证', () => {
    expect(hasHit('原配', 'builtin-121')).toBe(true);
    expect(hasHit('官配', 'builtin-122')).toBe(true);
    expect(hasHit('苹果同款', 'builtin-123')).toBe(true);
    expect(hasHit('苹果同源', 'builtin-124')).toBe(true);
    expect(hasHit('大厂同源', 'builtin-125')).toBe(true);
    expect(hasHit('同源工艺', 'builtin-126')).toBe(true);
    expect(hasHit('同源材质', 'builtin-127')).toBe(true);
    expect(hasHit('同源方案', 'builtin-128')).toBe(true);
    expect(hasHit('苹果PD认证', 'builtin-129')).toBe(true);
  });

  it('新国标专项：新国标电芯 / GB 47372-2026', () => {
    expect(hasHit('新国标电芯', 'builtin-130')).toBe(true);
    expect(hasHit('GB 47372-2026', 'builtin-131')).toBe(true);
  });

  it('促销合规：限时优惠 / 赠送 / 买即送 / 贴坏包赔 / 质保 / 运费险 / 安心用电险 / 保价 / 假一赔十 / 次日达', () => {
    expect(hasHit('限时优惠', 'builtin-132')).toBe(true);
    expect(hasHit('限时秒杀', 'builtin-132')).toBe(true);
    expect(hasHit('赠送', 'builtin-133')).toBe(true);
    expect(hasHit('买即送', 'builtin-134')).toBe(true);
    expect(hasHit('下单即送', 'builtin-134')).toBe(true);
    expect(hasHit('购买即送', 'builtin-134')).toBe(true);
    expect(hasHit('贴坏包赔', 'builtin-135')).toBe(true);
    expect(hasHit('质保', 'builtin-136')).toBe(true);
    expect(hasHit('保修', 'builtin-136')).toBe(true);
    expect(hasHit('延保', 'builtin-136')).toBe(true);
    expect(hasHit('运费险', 'builtin-137')).toBe(true);
    expect(hasHit('安心用电险', 'builtin-138')).toBe(true);
    expect(hasHit('保价', 'builtin-139')).toBe(true);
    expect(hasHit('价保', 'builtin-139')).toBe(true);
    expect(hasHit('假一赔十', 'builtin-140')).toBe(true);
    expect(hasHit('次日达', 'builtin-141')).toBe(true);
  });
});

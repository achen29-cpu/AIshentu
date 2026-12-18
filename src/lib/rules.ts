/**
 * 规则库：内置违禁词库（141 条）、规则文档解析（TXT / CSV / XLSX / XLS）、规则模板生成。
 *
 * 解析容错：
 * - 编码：UTF-8（含 BOM）优先，失败回退 GBK。
 * - 表头：自动识别中英文列名；无表头时按 [词, 类别, 级别, 说明, 别名, 匹配方式, 豁免短语] 兜底。
 * - 列缺失：类别默认「未分类」，级别默认「中」，匹配方式按内容自动推断。
 * - 错误行：记录行号与原因，不阻断其余行的导入。
 * - 豁免短语列：命中片段落在豁免短语内时不报（支持 * 通配，详见 matcher.ts）。
 */
import * as XLSX from 'xlsx';
import type {
  MatchMode,
  ParsedRuleError,
  ParsedRuleFile,
  Rule,
  RuleSource,
  Severity,
} from './types';
import { downloadBlob, makeId, toCsvText } from './utils';
import { checkRegexSafety } from './regexSafety';

/* -------------------------------------------------------------------------- */
/* 常量与展示映射                                                              */
/* -------------------------------------------------------------------------- */

/** 类别顺序（内置词库按此顺序排列；规则库弹窗的类别筛选也按此顺序展示） */
export const RULE_CATEGORIES = [
  '极限夸大',
  '绝对承诺',
  '产品功效',
  '数据举证',
  '比较贬低',
  '资质荣誉',
  '品牌混淆',
  '新国标专项',
  '促销合规',
  '医疗功效',
  '虚假承诺',
  '诱导交易',
  '低俗敏感',
  '联系方式',
] as const;

/** 内置词库元信息：来源与口径日期（规则库弹窗 / 导出报告用于追溯） */
export const BUILTIN_LIBRARY_LABEL = '监管风险--补充标准 V1.2（2026-12-10）';

/** 内置词库来源说明（公司飞书表三张子表，数据截至 2026-12-10） */
export const BUILTIN_LIBRARY_SOURCES = [
  '严格执行（7 条核心标准）',
  '争议内容确定（66 项逐条结论）',
  '商讨同频内容（67 条最新口径）',
] as const;

export const SEVERITY_LABEL: Record<Severity, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

export const MODE_LABEL: Record<MatchMode, string> = {
  word: '精确词',
  phrase: '话术通配',
  regex: '正则',
};

export const SOURCE_LABEL: Record<RuleSource, string> = {
  builtin: '内置',
  imported: '导入',
  custom: '自建',
};

/* -------------------------------------------------------------------------- */
/* 内置违禁词库（141 条，对齐《监管风险--补充标准 V1.2》2026-12-10）              */
/* -------------------------------------------------------------------------- */

function builtin(
  no: string,
  term: string,
  category: string,
  severity: Severity,
  mode: MatchMode,
  description: string,
  aliases: string[] = [],
  exceptions: string[] = [],
): Rule {
  const rule: Rule = {
    id: `builtin-${no}`,
    term,
    aliases,
    category,
    severity,
    mode,
    description,
    enabled: true,
    source: 'builtin',
  };
  // 无豁免短语的内置规则不写 exceptions 字段（保持数据干净：exceptions 只出现在确有豁免的规则上）
  if (exceptions.length > 0) rule.exceptions = exceptions;
  return rule;
}

/**
 * 内置电商违禁词 / 违禁话术库（141 条，14 个类别）。
 * - 01-44 为初版内置示例库（语义保持不变）；
 * - 45-141 按公司《监管风险--补充标准 V1.2（2026-12-10）》三张子表
 *   （严格执行 7 条 / 争议确定 66 项 / 商讨同频 67 条）逐条落入可文本检测项；
 * - 每条 description 以「依据【…】」前缀标注口径来源与条件 / 例外要点；
 * - 图片 / OCR 无法自动判定的边界（证书真伪、参数一致性、图示与实物不符、商标侵权、
 *   平台差异、具体型号限制、品牌范围、需权威检测报告的功效声明等）仍需人工复核。
 */
export const BUILTIN_RULES: Rule[] = [
  // —— 极限夸大用语 ——
  builtin('01', '最便宜', '极限夸大', 'high', 'word', '绝对化用语，广告法禁用的「最」字类表述'),
  builtin('02', '最*便宜', '极限夸大', 'high', 'phrase', '通配话术：最便宜 / 最最便宜 / 最划算便宜 等（* 匹配 0-4 个字符）'),
  builtin('03', '全网最*', '极限夸大', 'high', 'phrase', '通配话术：全网最低 / 全网最低价 / 全网最便宜 等'),
  builtin('04', '史上最*', '极限夸大', 'high', 'phrase', '通配话术：史上最低价 / 史上最便宜 等'),
  builtin('05', '第一', '极限夸大', 'high', 'word', '「第一」类绝对化用语（如：销量第一、排名第一）'),
  builtin('06', '顶级', '极限夸大', 'high', 'word', '绝对化等级用语', ['顶尖']),
  builtin('07', '国家级', '极限夸大', 'high', 'word', '绝对化等级用语，无权威证明不得使用'),
  builtin('08', '世界级', '极限夸大', 'high', 'word', '绝对化等级用语'),
  builtin('09', '100%', '极限夸大', 'high', 'word', '绝对化百分比承诺', ['百分百']),
  builtin('10', '绝对', '极限夸大', 'high', 'word', '绝对化用语（如：绝对有效、绝对舒适）'),
  builtin('11', '万能', '极限夸大', 'medium', 'word', '夸大功效的绝对化表述'),
  builtin('12', '独一无二', '极限夸大', 'medium', 'word', '排他性绝对化表述'),
  builtin('13', '疯抢', '极限夸大', 'medium', 'word', '制造虚假抢购氛围的夸大用语'),
  builtin('14', '永久有效', '虚假承诺', 'medium', 'word', '无法验证的永久性承诺', ['永久使用']),
  // —— 医疗功效 ——
  builtin('15', '根治', '医疗功效', 'high', 'word', '医疗功效断言，非药品/医疗器械不得宣称', ['彻底根治']),
  builtin('16', '治愈', '医疗功效', 'high', 'word', '医疗功效断言'),
  builtin('17', '抗癌', '医疗功效', 'high', 'word', '疾病治疗功效断言', ['防癌']),
  builtin('18', '降血压', '医疗功效', 'high', 'word', '疾病治疗功效断言', ['降血脂', '降血糖']),
  builtin('19', '消炎', '医疗功效', 'high', 'word', '医疗功效断言'),
  builtin('20', '无副作用', '医疗功效', 'high', 'word', '医疗安全性承诺', ['零副作用', '没有副作用']),
  builtin('21', '治疗', '医疗功效', 'high', 'word', '医疗行为表述，普通商品不得宣称'),
  builtin('22', '增强免疫力', '医疗功效', 'high', 'word', '保健功能宣称', ['提高免疫力']),
  // —— 虚假承诺 ——
  builtin('23', '无效退款', '虚假承诺', 'high', 'word', '无法验证的效果承诺', ['无效退全款']),
  builtin('24', '永不反弹', '虚假承诺', 'high', 'word', '绝对化效果承诺', ['永不复发']),
  builtin('25', '立马见效', '虚假承诺', 'high', 'word', '承诺即时效果', ['立刻见效', '马上见效', '立竿见影']),
  builtin('26', '7天*见效', '虚假承诺', 'medium', 'phrase', '通配话术：7天见效 / 7天快速见效 等'),
  builtin('27', '保证有效', '虚假承诺', 'medium', 'word', '效果保证类承诺', ['包治百病']),
  builtin('28', '一次见效', '虚假承诺', 'medium', 'word', '效果保证类承诺'),
  builtin('29', '错过*等一年', '虚假承诺', 'medium', 'phrase', '制造紧迫感的营销话术：错过等一年 / 错过今天等一年'),
  // —— 诱导交易 ——
  builtin('30', '加*微信', '诱导交易', 'high', 'phrase', '引导添加私人微信（加微信 / 加我微信 / 加客服微信）'),
  builtin('31', '加V', '诱导交易', 'high', 'word', '引导添加微信的变体写法', ['加vx', '加v信', '加wx', '加威']),
  builtin('32', '点击*链接', '诱导交易', 'high', 'phrase', '引导点击站外链接（点击链接 / 点击下方链接）'),
  builtin('33', '私下交易', '诱导交易', 'high', 'word', '引导脱离平台交易', ['私下转账', '私下付款']),
  builtin('34', '扫码*领取', '诱导交易', 'high', 'phrase', '扫码引流话术（扫码领取 / 扫码即可领取）'),
  builtin('35', '内部优惠', '诱导交易', 'medium', 'word', '诱导私下交易的内部渠道话术', ['内部价', '内部渠道']),
  builtin('36', '私信我', '诱导交易', 'medium', 'word', '引导私信脱离平台沟通', ['私聊我']),
  // —— 低俗敏感 ——
  builtin('37', '丰胸', '低俗敏感', 'high', 'word', '低俗 / 敏感身体功效营销'),
  builtin('38', '壮阳', '低俗敏感', 'high', 'word', '低俗 / 敏感身体功效营销'),
  builtin('39', '博彩', '低俗敏感', 'high', 'word', '违法敏感内容', ['赌博']),
  builtin('40', '代孕', '低俗敏感', 'high', 'word', '违法敏感内容'),
  // —— 联系方式（正则） ——
  builtin('41', '1[3-9]\\d{9}', '联系方式', 'high', 'regex', '正则：中国大陆手机号'),
  builtin('42', '(微信|vx|wx|v信)[a-z0-9]{5,}', '联系方式', 'high', 'regex', '正则：微信号 / vx 号（作用于归一化文本）'),
  builtin('43', 'qq\\d{5,}', '联系方式', 'medium', 'regex', '正则：QQ 号'),
  builtin('44', '(https?://|www\\.)[a-z0-9.-]+', '联系方式', 'high', 'regex', '正则：站外网址（含标点，走 OCR 原文回退匹配）'),

  // —— A 极限夸大 45-64（补充标准） ——
  builtin('45', '天花板', '极限夸大', 'high', 'word', '依据【争议·极限用语】「天花板」表行业极致，属绝对化夸大，无权威依据不得使用'),
  builtin('46', '极致', '极限夸大', 'high', 'word', '依据【严格执行·广告法绝对化用语】「极致」为绝对化程度表述，禁用'),
  builtin('47', '极速', '极限夸大', 'medium', 'word', '依据【争议·极限用语】「极速」暗示极限性能，需可验证依据，先标记由运营复核'),
  builtin('48', '顶配', '极限夸大', 'high', 'word', '依据【争议·等级用语】「顶配」为最高等级暗示，无依据不得使用'),
  builtin('49', '领先', '极限夸大', 'high', 'word', '依据【争议·排他性表述】「领先」需权威可验证依据（如第三方报告），否则禁用'),
  builtin('50', '开创', '极限夸大', 'high', 'word', '依据【争议·首创类表述】「开创」暗示行业开创者，需权威证明'),
  builtin('51', '领创', '极限夸大', 'high', 'word', '依据【争议·首创类表述】「领创」（引领开创）为首创类表述，需权威证明'),
  builtin('52', '首创', '极限夸大', 'high', 'word', '依据【严格执行·首创类表述】「首创」需权威证明，无证明禁用'),
  builtin('53', '首款', '极限夸大', 'high', 'word', '依据【严格执行·首款类表述】「首款」需权威证明，无证明禁用'),
  builtin('54', '首选', '极限夸大', 'medium', 'word', '依据【争议·首选类表述】「首选」为排他性推荐；例外：图拉斯自身产品/型号宣传「图拉斯xx首选」（如 图拉斯防摔首选 / 图拉斯17首选）可豁免；「17首选」「行业首选」仍命中', [], ['图拉斯*首选']),
  builtin('55', '率先', '极限夸大', 'medium', 'word', '依据【争议·首创类表述】「率先」暗示行业第一，需权威证明'),
  builtin('56', '全球', '极限夸大', 'high', 'word', '依据【严格执行·绝对化范围用语】「全球」为绝对化范围表述（全球首发 / 全球领先），无依据禁用'),
  builtin('57', '(?<![a-z])top(?![a-z])', '极限夸大', 'high', 'regex', '依据【争议·英文极限用语】英文 TOP 表顶级；边界匹配，不误伤 laptop / stop 等含 top 的单词'),
  builtin('58', '(?<![a-z])(top|no)1(?![a-z0-9])', '极限夸大', 'high', 'regex', '依据【争议·排名类表述】TOP1 / NO.1 属排名第一类表述，需权威可验证排名依据'),
  builtin('59', '最(低|好|强|快|安全|专业|先进|高|大|小|轻|薄|耐用|划算|推荐|优惠|实惠|便宜)', '极限夸大', 'high', 'regex', '依据【严格执行·广告法绝对化用语】「最」+ 形容词的绝对化表述（最低 / 最好 / 最强 / 最快 / 最安全 等）；不误伤「最近」「最后」'),
  builtin('60', '(一秒|秒)(识别|解锁|充|吸|贴|开|连|传)', '极限夸大', 'high', 'regex', '依据【争议·极限时效】「一秒 / 秒 + 动作」表极限时效（一秒识别 / 秒充 / 秒贴 等）；不误伤「秒杀」'),
  builtin('61', '0卡顿', '极限夸大', 'high', 'word', '依据【争议·零缺陷承诺】「0卡顿」为绝对化性能承诺，无法验证'),
  builtin('62', '0划痕', '极限夸大', 'high', 'word', '依据【争议·零缺陷承诺】「0划痕 / 无划痕」为绝对化效果承诺，无法验证', ['无划痕']),
  builtin('63', '0容忍', '极限夸大', 'high', 'word', '依据【争议·绝对化表述】「0容忍」为绝对化态度表述'),
  builtin('64', '0缝隙', '极限夸大', 'high', 'word', '依据【争议·零缺陷承诺】「0缝隙 / 无缝隙」为绝对化贴合承诺', ['无缝隙']),

  // —— B 绝对承诺 65-79（补充标准） ——
  builtin('65', '无惧', '绝对承诺', 'high', 'word', '依据【争议·绝对承诺】「无惧」为无条件承诺（无惧跌落 / 无惧汗水），需可验证依据'),
  builtin('66', '不怕', '绝对承诺', 'medium', 'word', '依据【争议·绝对承诺】「不怕」为绝对承诺（不怕摔 / 不怕水），需可验证依据'),
  builtin('67', '永不', '绝对承诺', 'high', 'word', '依据【严格执行·绝对承诺】「永不」为永久性绝对承诺（永不发黄 / 永不脱落）'),
  builtin('68', '无忧', '绝对承诺', 'medium', 'word', '依据【争议·绝对承诺】「无忧」为无条件承诺（使用无忧 / 售后无忧）'),
  builtin('69', '彻底', '绝对承诺', 'medium', 'word', '依据【争议·绝对化表述】「彻底」为绝对化程度表述（彻底解决 / 彻底清除）'),
  builtin('70', '全兼容', '绝对承诺', 'high', 'word', '依据【争议·绝对兼容】「全兼容」为绝对兼容承诺，需权威兼容清单支撑'),
  builtin('71', '不降速', '绝对承诺', 'high', 'word', '依据【争议·绝对性能承诺】「不降速」为绝对性能承诺，需实测依据'),
  builtin('72', '不晃动', '绝对承诺', 'medium', 'word', '依据【争议·绝对承诺】「不晃动」为绝对化使用承诺'),
  builtin('73', '不沾指纹', '绝对承诺', 'high', 'word', '依据【争议·绝对承诺】「不沾指纹 / 不粘指纹」为绝对化效果承诺', ['不粘指纹']),
  builtin('74', '跌落无损伤', '绝对承诺', 'high', 'word', '依据【争议·绝对承诺】「跌落无损伤 / 跌落无损」为绝对化保护承诺', ['跌落无损']),
  builtin('75', '任意*卡顿', '绝对承诺', 'high', 'phrase', '依据【争议·绝对承诺】通配话术：任意场景不卡顿类表述（* 匹配 0-4 个字符）'),
  builtin('76', '不爆炸', '绝对承诺', 'high', 'word', '依据【严格执行·安全绝对承诺】「不爆炸」为绝对安全承诺，需权威检测报告'),
  builtin('77', '不鼓包', '绝对承诺', 'high', 'word', '依据【严格执行·安全绝对承诺】「不鼓包」为绝对安全承诺，需权威检测报告'),
  builtin('78', '边充*不发烫', '绝对承诺', 'high', 'phrase', '依据【争议·绝对承诺】通配话术：边充边用不发烫 / 边充不发烫 等（* 匹配 0-4 个字符）'),
  builtin('79', '从源头*热量', '绝对承诺', 'high', 'phrase', '依据【争议·绝对承诺】通配话术：从源头解决热量 / 从源头阻断热量 等（* 匹配 0-4 个字符）'),

  // —— C 产品功效 80-98（补充标准） ——
  builtin('80', '久用如新', '产品功效', 'high', 'word', '依据【争议·效果绝对化】「久用如新」为绝对化耐用承诺'),
  builtin('81', '冰感', '产品功效', 'high', 'word', '依据【争议·功效宣称】充电器 / 充电宝 / 充电线不得宣传「冰感」；本身带制冷或冰感产品（如无线充）可例外，冰芯为技术名可用'),
  builtin('82', '冰爽', '产品功效', 'high', 'word', '依据【争议·功效宣称】充电器 / 充电宝 / 充电线不得宣传「冰爽」；本身带制冷或冰感产品（如无线充）可例外，冰芯为技术名可用'),
  builtin('83', '主动式降温', '产品功效', 'high', 'word', '依据【争议·功效宣称】「主动式降温」需对应结构与检测依据，普通充电类产品不得宣称'),
  builtin('84', '不伤电池', '产品功效', 'high', 'word', '依据【争议·功效承诺】「不伤电池 / 不损伤电池 / 不伤电池健康」为绝对化功效承诺，需检测报告', ['不损伤电池', '不伤电池健康', '不损伤电池健康']),
  builtin('85', '不伤机', '产品功效', 'high', 'word', '依据【争议·功效承诺】「不伤机 / 不伤手机」为绝对化功效承诺；「不易伤机」属合规表述不命中', ['不伤手机'], ['不易伤机']),
  builtin('86', '不伤背板', '产品功效', 'high', 'word', '依据【争议·功效承诺】「不伤背板」为绝对化功效承诺'),
  builtin('87', '不会划伤', '产品功效', 'medium', 'word', '依据【争议·功效承诺】「不会划伤 / 不划伤手机」为绝对化承诺', ['不划伤手机']),
  builtin('88', '不发黄', '产品功效', 'high', 'word', '依据【争议·功效承诺】「不发黄」为绝对化承诺；「不易发黄」属合规表述不命中', [], ['不易发黄']),
  builtin('89', '用到换手机', '产品功效', 'medium', 'word', '依据【争议·时效承诺】「用到换手机」为无法验证的耐用承诺'),
  builtin('90', '持续低温', '产品功效', 'high', 'word', '依据【争议·功效宣称】「持续低温」为绝对化温控宣称，需检测依据'),
  builtin('91', '无感', '产品功效', 'medium', 'word', '依据【争议·体验宣称】「无感」为绝对化体验宣称；例外：结构件「无感支架」可豁免；「充电宝无感」仍命中', [], ['无感支架']),
  builtin('92', '无突起', '产品功效', 'medium', 'word', '依据【争议·结构宣称】「无突起」为绝对化结构宣称（如 镜头无突起）'),
  builtin('93', '防爆', '产品功效', 'medium', 'word', '依据【争议·安全宣称】「防爆」需权威防爆检测依据'),
  builtin('94', '护眼', '产品功效', 'medium', 'word', '依据【争议·功效宣称】「护眼」需权威护眼认证或检测依据'),
  builtin('95', 'AR增透', '产品功效', 'high', 'word', '依据【争议·光学宣称】「AR增透」需对应镀膜工艺与检测依据'),
  builtin('96', 'AR抗反射', '产品功效', 'medium', 'word', '依据【争议·光学宣称】「AR抗反射」需对应镀膜工艺与检测依据'),
  builtin('97', '折叠*防摔', '产品功效', 'high', 'phrase', '依据【争议·功效宣称】通配话术：折叠手机壳防摔 / 折叠屏防摔 等（* 匹配 0-4 个字符）'),
  builtin('98', '无需托运', '产品功效', 'high', 'word', '依据【争议·绝对便利】「无需托运」为绝对化便利宣称，需符合航空运输规定'),

  // —— D 比较贬低 99-105（补充标准） ——
  builtin('99', '拉踩', '比较贬低', 'medium', 'word', '依据【争议·比较贬低】「拉踩」为贬低竞品的比较表述'),
  builtin('100', '吊打', '比较贬低', 'high', 'word', '依据【严格执行·比较贬低】「吊打」贬低竞品，禁用'),
  builtin('101', '碾压', '比较贬低', 'high', 'word', '依据【严格执行·比较贬低】「碾压」贬低竞品，禁用'),
  builtin('102', '完胜', '比较贬低', 'high', 'word', '依据【严格执行·比较贬低】「完胜」贬低竞品，禁用'),
  builtin('103', '强过裸机', '比较贬低', 'high', 'word', '依据【争议·比较表述】「强过裸机」为与裸机比较的夸大表述；「美过裸机」等外观表述允许，不命中', [], ['美过裸机']),
  builtin('104', '超越原屏', '比较贬低', 'high', 'word', '依据【争议·比较表述】「超越原屏」为与原件比较的夸大表述'),
  builtin('105', '远超*', '比较贬低', 'medium', 'phrase', '依据【争议·比较表述】通配话术：远超竞品 / 远超同行 等（* 匹配 0-4 个字符）'),

  // —— E 数据举证 106-111（补充标准） ——
  builtin('106', '缓解*电池健康衰减', '数据举证', 'medium', 'phrase', '依据【争议·数据举证】通配话术：缓解 20% 电池健康衰减 等；需权威检测报告支撑'),
  builtin('107', '比国标低*度', '数据举证', 'high', 'phrase', '依据【争议·数据举证】通配话术：比国标低 20 度 等；需权威检测报告支撑'),
  builtin('108', '\\d+w反馈', '数据举证', 'medium', 'regex', '依据【争议·数据举证】正则：400w反馈 / 65w反馈 等功率反馈数据；需权威检测报告支撑'),
  builtin('109', '(充电|可充)\\d+次', '数据举证', 'medium', 'regex', '依据【争议·数据举证】正则：充电 5 次 / 可充 8 次 等次数数据；需权威检测报告支撑'),
  builtin('110', '续航\\d+小时', '数据举证', 'medium', 'regex', '依据【争议·数据举证】正则：续航 3 小时 等续航数据；需权威检测报告支撑'),
  builtin('111', '闪充*续航', '数据举证', 'medium', 'phrase', '依据【争议·数据举证】通配话术：闪充 10 分钟续航 3 小时 等；需权威检测报告支撑'),

  // —— F 资质荣誉 112-119（补充标准） ——
  builtin('112', 'CCTV', '资质荣誉', 'high', 'word', '依据【严格执行·资质荣誉】「CCTV」为媒体背书表述，需授权证明'),
  builtin('113', '央视', '资质荣誉', 'high', 'word', '依据【严格执行·资质荣誉】「央视 / 中央电视台」为媒体背书表述，需授权证明', ['中央电视台']),
  builtin('114', '沙利文', '资质荣誉', 'high', 'word', '依据【争议·资质荣誉】「沙利文 / 弗若斯特沙利文」为第三方机构背书，需授权与报告证明', ['弗若斯特沙利文']),
  builtin('115', '(?<![a-z])apr(?![a-z])', '资质荣誉', 'high', 'regex', '依据【争议·资质荣誉】正则：APR 认证 / 排名类表述；边界匹配不误伤 April 等单词'),
  builtin('116', '中国质量中心', '资质荣誉', 'medium', 'word', '依据【争议·资质荣誉】「中国质量中心」为机构背书，需权威证明'),
  builtin('117', '独家', '资质荣誉', 'medium', 'word', '依据【争议·排他性表述】「独家」为排他性表述，需授权证明'),
  builtin('118', '军工级', '资质荣誉', 'high', 'word', '依据【严格执行·资质荣誉】「军工级」需军工相关资质与检测依据'),
  builtin('119', '军工防摔', '资质荣誉', 'high', 'word', '依据【严格执行·资质荣誉】「军工防摔」需军工相关资质与检测依据'),

  // —— G 品牌混淆 120-129（补充标准） ——
  builtin('120', '官方', '品牌混淆', 'medium', 'word', '依据【争议·品牌混淆】「官方」暗示官方授权 / 官方渠道；例外：官方正品 / 官方店铺 / 官方旗舰店 / 官方立减 / 官方PD认证可豁免；官方推荐 / 官方认证 / 官方品质仍命中；「非官方正品」等否定前缀不豁免', [], ['官方正品', '官方店铺', '官方旗舰店', '官方立减', '官方PD认证']),
  builtin('121', '原配', '品牌混淆', 'high', 'word', '依据【争议·品牌混淆】「原配」暗示原厂配件，需授权证明'),
  builtin('122', '官配', '品牌混淆', 'high', 'word', '依据【争议·品牌混淆】「官配」暗示官方配件，需授权证明'),
  builtin('123', '苹果同款', '品牌混淆', 'high', 'word', '依据【严格执行·品牌混淆】「苹果同款」借用他人品牌，禁用'),
  builtin('124', '苹果同源', '品牌混淆', 'high', 'word', '依据【严格执行·品牌混淆】「苹果同源」借用他人品牌，禁用'),
  builtin('125', '大厂同源', '品牌混淆', 'high', 'word', '依据【争议·品牌混淆】「大厂同源」暗示大厂供应链，需可验证依据'),
  builtin('126', '同源工艺', '品牌混淆', 'medium', 'word', '依据【争议·品牌混淆】「同源工艺」暗示同厂工艺，需可验证依据'),
  builtin('127', '同源材质', '品牌混淆', 'medium', 'word', '依据【争议·品牌混淆】「同源材质」暗示同厂材质，需可验证依据'),
  builtin('128', '同源方案', '品牌混淆', 'medium', 'word', '依据【争议·品牌混淆】「同源方案」暗示同厂方案，需可验证依据'),
  builtin('129', '苹果PD认证', '品牌混淆', 'high', 'word', '依据【争议·品牌混淆】「苹果PD认证」暗示苹果认证，需授权证明；「官方PD认证」属允许表述，不命中', [], ['官方PD认证']),

  // —— H 新国标专项 130-131（补充标准） ——
  builtin('130', '新国标', '新国标专项', 'high', 'word', '依据【同频 2026-12-10·新国标专项】「新国标」需与实际执行标准一致；例外：满足新国标测试要求（含 满足新国标测试要求电芯）可豁免；新国标电芯 / 符合新国标测试要求 / 不满足新国标测试要求仍命中', [], ['满足新国标测试要求', '满足新国标测试要求电芯']),
  builtin('131', 'GB 47372', '新国标专项', 'high', 'word', '依据【同频 2026-12-10·新国标专项】「GB 47372」为充电宝等产品新国标编号（GB 47372-2026），需与实际执行标准一致'),

  // —— I 促销合规 132-141（补充标准） ——
  builtin('132', '限时(优惠|特惠|折扣|秒杀|抢购|赠送|立减|活动|福利|促销)', '促销合规', 'medium', 'regex', '依据【同频 2026-12-10·促销合规】正则：限时优惠 / 限时特惠 / 限时折扣 / 限时秒杀 / 限时抢购 等限时促销话术'),
  builtin('133', '赠送', '促销合规', 'medium', 'word', '依据【同频 2026-12-10·促销合规】「赠送」需明确赠品与条件，避免虚假促销'),
  builtin('134', '买即送', '促销合规', 'medium', 'word', '依据【同频 2026-12-10·促销合规】「买即送 / 下单即送 / 购买即送」需明确赠品与条件', ['下单即送', '购买即送']),
  builtin('135', '贴坏包赔', '促销合规', 'medium', 'word', '依据【同频 2026-12-10·促销合规】「贴坏包赔」为售后承诺，需明确赔付条件'),
  builtin('136', '质保', '促销合规', 'medium', 'word', '依据【同频 2026-12-10·促销合规】「质保 / 保修 / 延保」为售后承诺，需明确期限与范围', ['保修', '延保']),
  builtin('137', '运费险', '促销合规', 'low', 'word', '依据【同频 2026-12-10·促销合规】「运费险」为促销权益表述，需与实际权益一致'),
  builtin('138', '安心用电险', '促销合规', 'medium', 'word', '依据【同频 2026-12-10·促销合规】「安心用电险」为保险类权益表述，需与实际权益一致'),
  builtin('139', '保价', '促销合规', 'medium', 'word', '依据【同频 2026-12-10·促销合规】「保价 / 价保」为价格保护承诺，需明确规则', ['价保']),
  builtin('140', '假一赔十', '促销合规', 'medium', 'word', '依据【同频 2026-12-10·促销合规】「假一赔十」为绝对化赔付承诺，需明确规则'),
  builtin('141', '次日达', '促销合规', 'medium', 'word', '依据【同频 2026-12-10·促销合规】「次日达」为时效承诺，需与实际物流能力一致'),
];

/** 复制一份内置规则（深拷贝 aliases 与 exceptions） */
export function cloneBuiltinRules(): Rule[] {
  return BUILTIN_RULES.map((rule) => {
    const copy: Rule = { ...rule, aliases: [...rule.aliases] };
    if (rule.exceptions) copy.exceptions = [...rule.exceptions];
    return copy;
  });
}

/* -------------------------------------------------------------------------- */
/* 文本解码 / 分隔文本解析                                                      */
/* -------------------------------------------------------------------------- */

/** UTF-8 严格解码优先，失败回退 GBK，最后容错 UTF-8 */
export function decodeTextBytes(bytes: Uint8Array): { text: string; encoding: string } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text, encoding: 'utf-8' };
  } catch {
    try {
      const text = new TextDecoder('gbk').decode(bytes);
      return { text, encoding: 'gbk' };
    } catch {
      const text = new TextDecoder('utf-8').decode(bytes);
      return { text, encoding: 'utf-8（容错）' };
    }
  }
}

/** 解析 CSV / TSV 文本为二维数组（支持引号转义与换行） */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const src = (text ?? '').replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** 猜测 CSV 分隔符（逗号 / 分号 / 制表符） */
export function detectDelimiter(text: string): string {
  const sample = (text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  const candidates = [',', ';', '\t'];
  let best = ',';
  let bestCount = -1;
  for (const c of candidates) {
    let count = 0;
    let inQuotes = false;
    for (const ch of sample) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === c && !inQuotes) count += 1;
    }
    if (count > bestCount) {
      bestCount = count;
      best = c;
    }
  }
  return best;
}

/* -------------------------------------------------------------------------- */
/* 字段识别                                                                    */
/* -------------------------------------------------------------------------- */

type FieldKey = 'term' | 'category' | 'severity' | 'aliases' | 'mode' | 'description' | 'exceptions';

const HEADER_ALIASES: Record<FieldKey, string[]> = {
  term: [
    '违禁词',
    '违禁词/话术',
    '违禁话术',
    '关键词',
    '敏感词',
    '词',
    '话术',
    '词/话术',
    'word',
    'keyword',
    'keywords',
    'term',
    'pattern',
    '规则',
    '规则词',
    '内容',
    '文本',
    'text',
  ],
  category: ['类别', '分类', 'category', '品类', '类型', '分组', 'group'],
  severity: ['级别', '严重级别', '严重程度', 'level', 'severity', '风险等级', '等级', '风险'],
  aliases: ['别名', '变体', '别名/变体', 'aliases', 'alias', '同义词', '别称'],
  mode: ['匹配方式', '匹配模式', '方式', '模式', 'type', 'match', 'matchmode', 'match_type', 'mode'],
  description: ['说明', '备注', '描述', 'description', 'desc', 'remark', 'note', 'notes', '原因', '依据'],
  exceptions: [
    '豁免短语',
    '豁免词',
    '豁免',
    '白名单',
    '例外',
    '例外短语',
    'exceptions',
    'exception',
    'allowlist',
    'whitelist',
  ],
};

function normalizeHeader(cell: string): string {
  return (cell ?? '').trim().toLowerCase().replace(/[\s_\-（）()【】[\]:：/]/g, '');
}

const HEADER_LOOKUP: Record<string, FieldKey> = (() => {
  const map: Record<string, FieldKey> = {};
  (Object.keys(HEADER_ALIASES) as FieldKey[]).forEach((key) => {
    for (const alias of HEADER_ALIASES[key]) {
      map[normalizeHeader(alias)] = key;
    }
  });
  return map;
})();

function matchHeaderField(cell: string): FieldKey | null {
  const key = normalizeHeader(cell);
  if (!key) return null;
  return HEADER_LOOKUP[key] ?? null;
}

/** 识别表头行：命中「违禁词」列，或至少命中 2 个已知字段 */
function mapHeaderRow(cells: string[]): Partial<Record<FieldKey, number>> | null {
  const map: Partial<Record<FieldKey, number>> = {};
  let recognized = 0;
  cells.forEach((cell, index) => {
    const field = matchHeaderField(cell);
    if (field && map[field] === undefined) {
      map[field] = index;
      recognized += 1;
    }
  });
  if (map.term !== undefined) return map;
  if (recognized >= 2) return map;
  return null;
}

/** 解析严重级别文本，无法识别时返回 fallback */
export function parseSeverity(value: string, fallback: Severity = 'medium'): Severity {
  const v = (value ?? '').trim().toLowerCase();
  if (!v) return fallback;
  if (['高', '严重', '紧急', '高危', 'high', 'h', '3', '红'].includes(v)) return 'high';
  if (['中', '一般', '中危', 'medium', 'mid', 'm', '2', '橙'].includes(v)) return 'medium';
  if (['低', '轻', '低危', '提示', 'low', 'l', '1', '黄'].includes(v)) return 'low';
  if (v.startsWith('高')) return 'high';
  if (v.startsWith('中')) return 'medium';
  if (v.startsWith('低')) return 'low';
  return fallback;
}

/** 解析匹配方式文本；为空时按词面自动推断（/.../flags → regex，含 * → phrase） */
export function parseMode(value: string, term: string): MatchMode {
  const v = (value ?? '').trim().toLowerCase();
  if (v) {
    if (['正则', '正则表达式', 'regex', 'regexp', 're'].includes(v)) return 'regex';
    if (['话术', '通配', '通配符', 'phrase', 'wildcard', 'pattern'].includes(v)) return 'phrase';
    if (['词', '精确词', '关键词', 'word', 'exact', 'keyword'].includes(v)) return 'word';
    if (v.includes('正则') || v.includes('regex')) return 'regex';
    if (v.includes('话术') || v.includes('通配')) return 'phrase';
    if (v.includes('词') || v.includes('word')) return 'word';
  }
  const trimmed = term.trim();
  if (/^\/[\s\S]+\/[a-z]*$/.test(trimmed)) return 'regex';
  if (trimmed.includes('*')) return 'phrase';
  return 'word';
}

function parseAliases(value: string): string[] {
  const out: string[] = [];
  for (const part of (value ?? '').split(/[,，;；、|]/)) {
    const alias = part.trim();
    if (alias && !out.includes(alias)) out.push(alias);
  }
  return out;
}

function extractRegexBody(term: string): string {
  const match = /^\/([\s\S]+)\/([a-z]*)$/.exec(term.trim());
  return match ? match[1] : term.trim();
}

function buildRuleFromCells(
  cells: string[],
  colMap: Partial<Record<FieldKey, number>>,
  rowNo: number,
  errors: ParsedRuleError[],
): Rule | null {
  const cellAt = (field: FieldKey): string => {
    const index = colMap[field];
    if (index === undefined) return '';
    return (cells[index] ?? '').trim();
  };

  const term = cellAt('term');
  if (!term) {
    if (cells.some((c) => (c ?? '').trim() !== '')) {
      errors.push({ row: rowNo, message: '缺少违禁词/话术，已跳过' });
    }
    return null;
  }

  const mode = parseMode(cellAt('mode'), term);
  if (mode === 'regex') {
    const body = extractRegexBody(term);
    try {
      // eslint-disable-next-line no-new
      new RegExp(body);
    } catch {
      errors.push({ row: rowNo, message: `正则表达式无效，已跳过：${term}` });
      return null;
    }
    // 过长 / 嵌套量词（如 (a+)+）等存在灾难性回溯风险的正则拒绝导入
    const safety = checkRegexSafety(body);
    if (!safety.safe) {
      errors.push({ row: rowNo, message: `${safety.reason}：${term}` });
      return null;
    }
  }

  const rule: Rule = {
    id: makeId('rule'),
    term,
    aliases: parseAliases(cellAt('aliases')),
    exceptions: parseAliases(cellAt('exceptions')),
    category: cellAt('category') || '未分类',
    severity: parseSeverity(cellAt('severity')),
    mode,
    description: cellAt('description'),
    enabled: true,
    source: 'imported',
  };
  return rule;
}

/* -------------------------------------------------------------------------- */
/* 规则文档解析入口                                                             */
/* -------------------------------------------------------------------------- */

/**
 * 解析规则文档。
 * @param fileName 文件名（用于判断格式）
 * @param data 文件二进制内容（ArrayBuffer）
 * @throws 格式不支持 / 文件为空 / 非法 Excel 时抛出 Error
 */
export function parseRuleFile(fileName: string, data: ArrayBuffer): ParsedRuleFile {
  const lower = (fileName ?? '').toLowerCase();
  const format: ParsedRuleFile['format'] = lower.endsWith('.txt')
    ? 'txt'
    : lower.endsWith('.csv')
      ? 'csv'
      : lower.endsWith('.xlsx') || lower.endsWith('.xls')
        ? 'xlsx'
        : 'unknown';
  if (format === 'unknown') {
    throw new Error('不支持的文件格式，请上传 TXT / CSV / XLSX / XLS 规则文档');
  }
  if (data.byteLength === 0) throw new Error('文件内容为空');

  let rows: string[][] = [];
  let encoding = '';
  if (format === 'xlsx') {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(new Uint8Array(data), { type: 'array' });
    } catch {
      throw new Error('Excel 文件解析失败，请确认文件未损坏');
    }
    if (!workbook.SheetNames.length) throw new Error('Excel 文件中没有工作表');
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const raw = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' });
    rows = raw.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []));
    encoding = 'xlsx';
  } else {
    const decoded = decodeTextBytes(new Uint8Array(data));
    encoding = decoded.encoding;
    if (format === 'csv') {
      rows = parseDelimited(decoded.text, detectDelimiter(decoded.text));
    } else {
      rows = decoded.text
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('//'))
        .map((line) => {
          if (line.includes('|')) return line.split('|').map((cell) => cell.trim());
          if (line.includes('\t')) return line.split('\t').map((cell) => cell.trim());
          return [line];
        });
    }
  }

  // 去掉全空行，保留原始行号（从 1 开始）
  const indexed: Array<{ rowNo: number; cells: string[] }> = [];
  rows.forEach((cells, index) => {
    const normalizedCells = cells.map((cell) => (cell ?? '').trim());
    if (normalizedCells.some((cell) => cell !== '')) {
      indexed.push({ rowNo: index + 1, cells: normalizedCells });
    }
  });

  const errors: ParsedRuleError[] = [];
  const rules: Rule[] = [];
  if (!indexed.length) {
    return { fileName, format, encoding, totalRows: 0, rules, errors };
  }

  let startIndex = 0;
  let colMap: Partial<Record<FieldKey, number>> | null = null;
  const headerMap = mapHeaderRow(indexed[0].cells);
  if (headerMap) {
    colMap = headerMap;
    startIndex = 1;
  }
  // 无表头时按合理列顺序兜底：词 / 类别 / 级别 / 说明 / 别名 / 匹配方式 / 豁免短语
  const effectiveMap: Partial<Record<FieldKey, number>> = colMap ?? {
    term: 0,
    category: 1,
    severity: 2,
    description: 3,
    aliases: 4,
    mode: 5,
    exceptions: 6,
  };

  if (colMap && colMap.term === undefined) {
    errors.push({ row: indexed[0].rowNo, message: '表头中未找到「违禁词 / 关键词 / 话术」列，无法导入' });
    return { fileName, format, encoding, totalRows: 0, rules, errors };
  }

  for (let i = startIndex; i < indexed.length; i += 1) {
    const { rowNo, cells } = indexed[i];
    const rule = buildRuleFromCells(cells, effectiveMap, rowNo, errors);
    if (rule) rules.push(rule);
  }

  return {
    fileName,
    format,
    encoding,
    totalRows: indexed.length - startIndex,
    rules,
    errors,
  };
}

/* -------------------------------------------------------------------------- */
/* 规则模板下载                                                                 */
/* -------------------------------------------------------------------------- */

export const RULE_TEMPLATE_HEADERS = [
  '违禁词/话术',
  '类别',
  '严重级别',
  '匹配方式',
  '别名/变体',
  '说明',
  '豁免短语',
];

export const RULE_TEMPLATE_ROWS: string[][] = [
  ['全网最低', '极限夸大', '高', '词', '', '绝对化用语，示例：全网最低价', ''],
  ['最*便宜', '极限夸大', '高', '话术', '', '通配话术：* 匹配 0-4 个任意字符', ''],
  ['加*微信', '诱导交易', '高', '话术', '加我微信|加客服微信', '引导添加私人微信', ''],
  ['1[3-9]\\d{9}', '联系方式', '高', '正则', '', '手机号正则；直接写模式，或 /pattern/flags', ''],
  ['无副作用', '医疗功效', '高', '词', '零副作用|没有副作用', '医疗功效 / 安全性承诺', ''],
  ['无效退款', '虚假承诺', '高', '词', '', '无法验证的效果承诺', ''],
  [
    '官方',
    '品牌混淆',
    '中',
    '词',
    '',
    '暗示官方授权；豁免 官方正品 / 官方店铺 / 官方旗舰店 / 官方立减 / 官方PD认证，「非官方正品」仍命中',
    '官方正品|官方店铺|官方旗舰店|官方立减|官方PD认证',
  ],
];

/** 生成规则模板 CSV 文本（含 UTF-8 BOM，Excel 直接打开不乱码） */
export function buildRuleTemplateCsv(): string {
  return `\uFEFF${toCsvText([RULE_TEMPLATE_HEADERS, ...RULE_TEMPLATE_ROWS])}\r\n`;
}

/** 下载 CSV 规则模板 */
export function downloadRuleTemplateCsv(): void {
  const blob = new Blob([buildRuleTemplateCsv()], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, '违禁词规则模板.csv');
}

/** 下载 XLSX 规则模板 */
export function downloadRuleTemplateXlsx(): void {
  const sheet = XLSX.utils.aoa_to_sheet([RULE_TEMPLATE_HEADERS, ...RULE_TEMPLATE_ROWS]);
  sheet['!cols'] = [
    { wch: 26 },
    { wch: 14 },
    { wch: 10 },
    { wch: 12 },
    { wch: 26 },
    { wch: 44 },
    { wch: 36 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '规则模板');
  const output = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const blob = new Blob([output], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  downloadBlob(blob, '违禁词规则模板.xlsx');
}

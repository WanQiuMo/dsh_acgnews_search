/**
 * ACG圈热点追踪 — Host half.
 *
 * Provides a small JSON-RPC HTTP endpoint (`/acg-hotspots/rpc`) that the Client
 * page calls. It performs real web searches through `ctx.web.search`, aggregates
 * the sources into hotspots (roughly 70% games / 30% other), persists a cache and
 * user state (default draft directory, tags, and self-managed model accounts) to
 * a JSON data directory, generates markdown drafts saved to the user's chosen
 * directory, and generates 延伸论点 through the enabled account's model.
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const inject = ['web', 'webServer']

const ROUTE = '/acg-hotspots/rpc'
const MAX_BODY = 1_000_000
const DAY_MS = 24 * 60 * 60 * 1000
const WINDOW_DAYS = 5
const DEEPSEEK_BASE = 'https://api.deepseek.com'

// 7 game queries + 3 other queries => ~70/30 composition at the query level.
const GAME_QUERIES = [
  '游戏 最新 热点 新闻 话题',
  '新游戏 发布 热门 上线',
  '手游 热门 事件 热点',
  'PC游戏 主机游戏 热点 话题',
  '电竞 赛事 热门 游戏',
  '游戏 版本更新 热门 讨论',
  '独立游戏 热门 新作 话题',
]
const OTHER_QUERIES = [
  '动画 新番 热点 话题',
  '二次元 ACG 热点 事件 讨论',
  '亚文化 网络热梗 二次元 现象',
]

// Additional query batches for "load more": each batch keeps the ~70/30 split.
const EXTRA_GAME_QUERIES_1 = [
  '游戏 圈 热议 话题 二游',
  '新游 预约 上线 曝光',
  '电竞 选手 转会 新闻',
  '单机 大作 新作 消息',
  '手游 活动 卡池 争议',
  '游戏 厂商 动态 财报',
  '动漫 IP 改编 游戏',
]
const EXTRA_OTHER_QUERIES_1 = [
  '动画 剧场版 定档 热议',
  '漫画 连载 热点 话题',
  '二次元 热梗 出圈 现象',
]
const EXTRA_GAME_QUERIES_2 = [
  '游戏 发布会 展会 新作',
  '独立游戏 获奖 好评',
  '电竞 比赛 战报 话题',
  '主机 独占 新作 传闻',
  '游戏 版本 平衡 改动',
  '游戏 主播 事件 热议',
  '网游 停服 回归 话题',
]
const EXTRA_OTHER_QUERIES_2 = [
  '动画 业界 新闻 争议',
  '漫画 完结 纪念 话题',
  '虚拟偶像 演唱会 热议',
]

const QUERY_BATCHES = [
  { game: GAME_QUERIES, other: OTHER_QUERIES },
  { game: EXTRA_GAME_QUERIES_1, other: EXTRA_OTHER_QUERIES_1 },
  { game: EXTRA_GAME_QUERIES_2, other: EXTRA_OTHER_QUERIES_2 },
]

// Keyword rules for automatic tagging. Order matters: first match wins per keyword.
const TAG_RULES = [
  ['游戏', /游戏|game|网游|手游|主机|PC游戏|端游/i],
  ['电竞', /电竞|赛事|比赛|战队|选手|esports|e-sports|LPL|KPL|TI|S赛/i],
  ['手游', /手游|手机游戏|移动端/i],
  ['主机', /主机|PlayStation|PS5|Xbox|Switch|任天堂/i],
  ['独立游戏', /独立游戏|indie|独立工作室/i],
  ['动画', /动画|anime|新番|番剧|剧场版|TV动画/i],
  ['漫画', /漫画|comic|连载/i],
  ['二次元', /二次元|ACG|宅/i],
  ['虚拟偶像', /虚拟偶像|Vtuber|V家|vocaloid|VTuber/i],
  ['同人', /同人|cosplay|周边|手办/i],
  ['亚文化', /亚文化|梗|meme|流行语|热梗/i],
  ['网络现象', /网络现象|热搜|出圈|爆火|刷屏|冲上热搜/i],
]

const GAME_KEYWORDS = /游戏|game|手游|主机|端游|电竞|赛事|战队|选手|steam|playstation|xbox|switch|任天堂|米哈游|原神|崩坏|王者荣耀|英雄联盟|LOL|DNF|valorant|apex/i
const OTHER_KEYWORDS = /动画|anime|新番|番剧|漫画|二次元|ACG|cosplay|同人|虚拟偶像|vtuber|梗|meme|亚文化|网络现象|热搜/i

// Traditional → Simplified Chinese one-to-one mapping for common characters.
// Only characters whose Simplified form differs are listed (identity pairs omitted).
const TRAD_SIMP = {
  這: '这', 們: '们', 來: '来', 個: '个', 時: '时', 會: '会', 說: '说', 話: '话', 與: '与', 為: '为', 於: '于',
  後: '后', 過: '过', 還: '还', 進: '进', 從: '从', 兩: '两', 長: '长', 門: '门', 問: '问', 間: '间',
  見: '见', 覺: '觉', 學: '学', 習: '习', 應: '应', 對: '对', 當: '当', 東: '东', 讓: '让', 裡: '里',
  開: '开', 關: '关', 無: '无', 經: '经', 現: '现', 場: '场', 發: '发', 頭: '头', 難: '难', 辦: '办',
  變: '变', 體: '体', 車: '车', 軍: '军', 運: '运', 動: '动', 畫: '画', 國: '国', 圖: '图', 專: '专',
  傳: '传', 轉: '转', 隊: '队', 際: '际', 邊: '边', 遠: '远', 熱: '热', 漢: '汉', 語: '语', 讀: '读',
  寫: '写', 聽: '听', 視: '视', 頻: '频', 網: '网', 絡: '络', 電: '电', 腦: '脑', 機: '机', 碼: '码',
  號: '号', 點: '点', 線: '线', 計: '计', 設: '设', 備: '备', 員: '员', 組: '组', 織: '织', 級: '级',
  統: '统', 領: '领', 導: '导', 師: '师', 創: '创', 業: '业', 務: '务', 實: '实', 質: '质', 觀: '观',
  眾: '众', 種: '种', 類: '类', 數: '数', 據: '据', 術: '术', 資: '资', 產: '产', 況: '况', 錯: '错',
  錄: '录', 認: '认', 識: '识', 談: '谈', 論: '论', 討: '讨', 證: '证', 試: '试', 訓: '训', 記: '记',
  議: '议', 訴: '诉', 訪: '访', 請: '请', 謝: '谢', 誰: '谁', 豈: '岂', 並: '并', 態: '态', 幫: '帮',
  標: '标', 構: '构', 檢: '检', 歡: '欢', 歲: '岁', 殺: '杀', 氣: '气', 濟: '济', 滿: '满', 濃: '浓',
  灣: '湾', 靈: '灵', 營: '营', 環: '环', 異: '异', 疊: '叠', 療: '疗', 癒: '愈', 盡: '尽', 盜: '盗',
  監: '监', 盤: '盘', 衝: '冲', 複: '复', 復: '复', 襲: '袭', 親: '亲', 觸: '触', 訊: '讯', 詞: '词',
  詩: '诗', 誠: '诚', 誤: '误', 謂: '谓', 諸: '诸', 買: '买', 賣: '卖', 費: '费', 貴: '贵', 賀: '贺',
  賴: '赖', 贊: '赞', 趨: '趋', 蹤: '踪', 輕: '轻', 載: '载', 較: '较', 農: '农', 連: '连', 遲: '迟',
  遷: '迁', 選: '选', 遺: '遗', 邏: '逻', 邁: '迈', 釋: '释', 鍾: '钟', 鐘: '钟', 鐵: '铁', 鑒: '鉴',
  鍵: '键', 鍋: '锅', 鋒: '锋', 鏡: '镜', 閃: '闪', 閉: '闭', 閂: '闩', 閱: '阅', 陣: '阵', 陽: '阳',
  陰: '阴', 階: '阶', 隨: '随', 隱: '隐', 離: '离', 雜: '杂', 雙: '双', 雞: '鸡', 雖: '虽', 雲: '云',
  霧: '雾', 靜: '静', 響: '响', 頂: '顶', 順: '顺', 須: '须', 頓: '顿', 預: '预', 頰: '颊', 顏: '颜',
  顯: '显', 風: '风', 飛: '飞', 飯: '饭', 飲: '饮', 飽: '饱', 飾: '饰', 館: '馆', 駕: '驾', 馬: '马',
  驚: '惊', 驗: '验', 髮: '发', 鬥: '斗', 鬧: '闹', 魚: '鱼', 鮮: '鲜', 鳥: '鸟', 鴨: '鸭', 龍: '龙',
  龜: '龟', 絲: '丝', 氾: '泛', 濫: '滥', 權: '权', 迴: '回', 戰: '战', 潰: '溃', 幹: '干', 憂: '忧',
  虧: '亏', 腦: '脑', 臟: '脏', 舊: '旧', 艷: '艳', 華: '华', 萬: '万', 蘇: '苏', 蘭: '兰', 節: '节',
  範: '范', 獲: '获', 衝: '冲', 補: '补', 裡: '里', 註: '注', 誌: '志', 讀: '读', 譯: '译', 讚: '赞',
  誘: '诱', 詳: '详', 稱: '称', 種: '种', 積: '积', 稱: '称', 繞: '绕', 繼: '继', 續: '续', 緒: '绪',
  緊: '紧', 綜: '综', 緩: '缓', 縱: '纵', 績: '绩', 網: '网', 維: '维', 總: '总', 績: '绩', 繞: '绕',
  繪: '绘', 給: '给', 絡: '络', 絕: '绝', 絞: '绞', 結: '结', 給: '给', 統: '统', 組: '组', 經: '经',
  練: '练', 線: '线', 繞: '绕', 縮: '缩', 繳: '缴', 讀: '读', 誘: '诱', 請: '请', 論: '论', 誰: '谁',
  調: '调', 談: '谈', 謝: '谢', 證: '证', 護: '护', 讓: '让', 訴: '诉', 訪: '访', 計: '计', 記: '记',
  許: '许', 設: '设', 識: '识', 議: '议', 譯: '译', 責: '责', 費: '费', 賀: '贺', 資: '资', 賓: '宾',
  賜: '赐', 賞: '赏', 買: '买', 賣: '卖', 賴: '赖', 贊: '赞', 賽: '赛', 贏: '赢', 趨: '趋', 躍: '跃',
  跡: '迹', 蹤: '踪', 車: '车', 載: '载', 輕: '轻', 較: '较', 轉: '转', 辦: '办', 邊: '边', 邏: '逻',
  遲: '迟', 遷: '迁', 選: '选', 遺: '遗', 還: '还', 邊: '边', 釋: '释', 鐵: '铁', 鋼: '钢', 鑒: '鉴',
  錢: '钱', 鋪: '铺', 鐘: '钟', 鍵: '键', 鍋: '锅', 鋒: '锋', 錯: '错', 鏡: '镜', 閃: '闪', 閉: '闭',
  問: '问', 閱: '阅', 聞: '闻', 隊: '队', 陽: '阳', 陰: '阴', 階: '阶', 際: '际', 隨: '随', 隱: '隐',
  離: '离', 難: '难', 雜: '杂', 雙: '双', 雞: '鸡', 雖: '虽', 雲: '云', 電: '电', 霧: '雾', 靜: '静',
  響: '响', 頂: '顶', 順: '顺', 須: '须', 頓: '顿', 預: '预', 領: '领', 頭: '头', 頻: '频', 頰: '颊',
  顏: '颜', 顯: '显', 風: '风', 飛: '飞', 飯: '饭', 飲: '饮', 飽: '饱', 飾: '饰', 館: '馆', 駕: '驾',
  馬: '马', 驚: '惊', 驗: '验', 髮: '发', 鬥: '斗', 鬧: '闹', 魚: '鱼', 鮮: '鲜', 鳥: '鸟', 龍: '龙',
  燒: '烧', 韓: '韩', 題: '题', 係: '系', 聯: '联', 樣: '样', 麼: '么', 兒: '儿', 歸: '归', 陳: '陈',
  陸: '陆', 樂: '乐', 燈: '灯', 爛: '烂', 獻: '献', 環: '环', 節: '节', 範: '范', 類: '类', 紙: '纸',
  約: '约', 細: '细', 終: '终', 紹: '绍', 絕: '绝', 練: '练', 縮: '缩', 繳: '缴', 調: '调', 護: '护',
  責: '责', 賓: '宾', 賜: '赐', 賞: '赏', 賽: '赛', 贏: '赢', 跡: '迹', 鋼: '钢', 錢: '钱', 鋪: '铺',
  聞: '闻', 劇: '剧', 勸: '劝', 縣: '县', 衛: '卫', 壓: '压', 塊: '块', 殼: '壳', 婦: '妇', 嬰: '婴',
  寶: '宝', 實: '实', 寬: '宽', 審: '审', 寫: '写', 專: '专', 尋: '寻', 導: '导', 塵: '尘', 層: '层',
  屬: '属', 峽: '峡', 島: '岛', 峯: '峰', 嶼: '屿', 廟: '庙', 廢: '废', 廣: '广', 廠: '厂', 廳: '厅',
  建: '建', 彈: '弹', 歸: '归', 強: '强', 錄: '录', 徵: '征', 態: '态', 懷: '怀', 戀: '恋', 憶: '忆',
  懲: '惩', 戰: '战', 戲: '戏', 戶: '户', 執: '执', 報: '报', 損: '损', 換: '换', 揮: '挥', 搖: '摇',
  損: '损', 搶: '抢', 搜: '搜', 搖: '摇', 敵: '敌', 數: '数', 斷: '断', 於: '于', 舊: '旧', 時: '时',
  暫: '暂', 書: '书', 會: '会', 東: '东', 樹: '树', 櫃: '柜', 檢: '检', 歡: '欢', 權: '权', 歸: '归',
  歲: '岁', 殘: '残', 殺: '杀', 毆: '殴', 氣: '气', 溫: '温', 測: '测', 準: '准', 滿: '满', 漁: '渔',
  滸: '浒', 漢: '汉', 漲: '涨', 漸: '渐', 潛: '潜', 潤: '润', 潑: '泼', 潔: '洁', 澤: '泽', 濃: '浓',
  濟: '济', 濤: '涛', 灣: '湾', 燈: '灯', 燒: '烧', 燙: '烫', 營: '营', 燦: '灿', 爭: '争', 爺: '爷',
  牆: '墙', 牆: '墙', 獨: '独', 獲: '获', 獻: '献', 現: '现', 環: '环', 產: '产', 畝: '亩', 異: '异',
  當: '当', 疊: '叠', 療: '疗', 癒: '愈', 瘋: '疯', 監: '监', 盤: '盘', 眾: '众', 盜: '盗', 盡: '尽',
  睜: '睁', 瞞: '瞒', 知: '知', 碼: '码', 礁: '礁', 礎: '础', 禮: '礼', 禪: '禅', 積: '积',
  稱: '称', 穩: '稳', 競: '竞', 筆: '笔', 節: '节', 範: '范', 築: '筑', 糧: '粮', 糾: '纠', 紀: '纪',
  約: '约', 紅: '红', 純: '纯', 紙: '纸', 級: '级', 組: '组', 細: '细', 終: '终', 紹: '绍', 經: '经',
  結: '结', 給: '给', 絡: '络', 統: '统', 絲: '丝', 絞: '绞', 絕: '绝', 繼: '继', 續: '续', 緒: '绪',
  緊: '紧', 綜: '综', 緩: '缓', 縱: '纵', 績: '绩', 維: '维', 總: '总', 練: '练', 繞: '绕', 縮: '缩',
  繳: '缴', 繪: '绘', 繁: '繁', 繫: '系', 纏: '缠', 罰: '罚', 罵: '骂', 義: '义', 習: '习', 聯: '联',
  聽: '听', 職: '职', 聯: '联', 聶: '聂', 肅: '肃', 腸: '肠', 腳: '脚', 臉: '脸', 脫: '脱', 腦: '脑',
  腫: '肿', 腰: '腰', 腳: '脚', 興: '兴', 舉: '举', 舊: '旧', 舖: '铺', 藝: '艺', 蘭: '兰', 藥: '药',
  處: '处', 虛: '虚', 蟲: '虫', 衛: '卫', 衝: '冲', 裝: '装', 裡: '里', 補: '补', 複: '复', 襯: '衬',
  規: '规', 覽: '览', 覺: '觉', 觀: '观', 觸: '触', 計: '计', 訂: '订', 訊: '讯', 記: '记', 討: '讨',
  訓: '训', 訪: '访', 設: '设', 許: '许', 訴: '诉', 評: '评', 詞: '词', 試: '试', 詩: '诗', 誠: '诚',
  話: '话', 誤: '误', 說: '说', 請: '请', 諸: '诸', 讀: '读', 課: '课', 誰: '谁', 論: '论', 調: '调',
  談: '谈', 謝: '谢', 證: '证', 識: '识', 議: '议', 譯: '译', 護: '护', 變: '变', 讓: '让', 讚: '赞',
  貝: '贝', 負: '负', 貢: '贡', 財: '财', 責: '责', 貨: '货', 貪: '贪', 貧: '贫', 販: '贩', 貫: '贯',
  責: '责', 貴: '贵', 賀: '贺', 資: '资', 賓: '宾', 賜: '赐', 賞: '赏', 賴: '赖', 贊: '赞', 賽: '赛',
  贏: '赢', 趨: '趋', 跡: '迹', 蹤: '踪', 車: '车', 軌: '轨', 軍: '军', 軒: '轩', 軟: '软', 軸: '轴',
  較: '较', 載: '载', 輕: '轻', 轉: '转', 輪: '轮', 辦: '办', 邊: '边', 邏: '逻', 遲: '迟', 遷: '迁',
  選: '选', 遺: '遗', 還: '还', 釋: '释', 鋼: '钢', 鐵: '铁', 鑒: '鉴', 錢: '钱', 鋪: '铺', 鐘: '钟',
  鍵: '键', 鍋: '锅', 鋒: '锋', 錯: '错', 鏡: '镜', 閃: '闪', 閉: '闭', 問: '问', 閱: '阅', 聞: '闻',
  隊: '队', 陽: '阳', 陰: '阴', 階: '阶', 際: '际', 隨: '随', 隱: '隐', 離: '离', 難: '难', 雜: '杂',
  雙: '双', 雞: '鸡', 雖: '虽', 雲: '云', 電: '电', 霧: '雾', 靜: '静', 響: '响', 頂: '顶', 順: '顺',
  須: '须', 頓: '顿', 預: '预', 領: '领', 頭: '头', 頻: '频', 頰: '颊', 顏: '颜', 顯: '显', 風: '风',
  飛: '飞', 飯: '饭', 飲: '饮', 飽: '饱', 飾: '饰', 館: '馆', 駕: '驾', 驚: '惊', 驗: '验', 鬥: '斗',
  鬧: '闹', 龍: '龙', 龜: '龟',
}

function tradToSimp(text) {
  return String(text || '').split('').map((ch) => TRAD_SIMP[ch] || ch).join('')
}

const KANA_RE = /[\u3040-\u30ff]/
const CJK_RE = /[\u4e00-\u9fff]/
const LATIN_RE = /[A-Za-z]{3,}/

/** Whether text is foreign-language (Japanese kana or pure Latin) and needs model translation. */
function needsModelTranslation(text) {
  return KANA_RE.test(text) || (LATIN_RE.test(text) && !CJK_RE.test(text))
}

/** Resolve a stable data directory that survives across sessions. */
function resolveDataDir() {
  const profileDir = process.env.DSH_PROFILE_DIR
  if (profileDir) return join(profileDir, 'acg-hotspots')
  const home = process.env.DSH_HOME
  if (home) return join(home, 'acg-hotspots')
  return join(homedir(), '.dsh', 'acg-hotspots')
}

function hostnameOf(url) {
  try { return new URL(url).hostname } catch { return url }
}

function safeTitle(title) {
  return String(title || '')
    .replace(/[\\/:*?"<>|#\n\r\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || '未命名热点'
}

function queryKey(title) {
  return String(title || '')
    .replace(/[【】\[\]()（）《》"'“”‘’·：:，,。.!！?？\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24)
}

function slug(id) {
  return createHash('sha1').update(id).digest('hex').slice(0, 16)
}

/** Normalize a URL for dedup: protocol + host + pathname, no query/fragment/trailing slash. */
function urlKey(url) {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.hostname}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return String(url || '').trim().split(/[?#]/)[0].replace(/\/+$/, '')
  }
}

/** Normalize a title for comparison: lowercase, drop punctuation/whitespace. */
function titleCore(title) {
  return String(title || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** True when `core` equals an existing core or shares a long prefix with one. */
function isDuplicateCore(core, cores) {
  if (!core) return false
  for (const c of cores) {
    if (c === core) return true
    const min = Math.min(c.length, core.length)
    if (min >= 8 && c.slice(0, min) === core.slice(0, min)) return true
  }
  return false
}

/** Extract strong identity phrases from a localized hotspot: 《...》 titles and English words. */
function hotspotEntities(h) {
  const text = `${h.title} ${h.summary || ''}`
  const titles = new Set()
  const words = new Set()
  for (const m of text.matchAll(/《([^》]{1,24})》/g)) {
    const p = m[1].trim().toLowerCase()
    if (p) titles.add(p)
  }
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]{4,}/g)) {
    words.add(m[0].toLowerCase())
  }
  return { titles, words }
}

/** True when a hotspot shares a strong identity with any seen hotspot. */
function isDuplicateEntities(ents, seenEntities) {
  for (const prev of seenEntities) {
    let strong = 0
    let weak = 0
    for (const t of ents.titles) if (prev.titles.has(t)) strong++
    for (const w of ents.words) if (prev.words.has(w)) {
      if (w.length >= 8) strong++
      else weak++
    }
    if (strong >= 1 || weak >= 2) return true
  }
  return false
}

/** Dedupe localized hotspots by title and identity phrases (URL handled upstream). */
function dedupeHotspots(hotspots) {
  const seenCores = []
  const seenEntities = []
  const result = []
  for (const h of hotspots) {
    const core = titleCore(h.title)
    if (core && isDuplicateCore(core, seenCores)) continue
    const ents = hotspotEntities(h)
    if (isDuplicateEntities(ents, seenEntities)) continue
    if (core) seenCores.push(core)
    seenEntities.push(ents)
    result.push(h)
  }
  return result
}

/** An error that maps to a 4xx response instead of a server 500. */
function httpError(message, status = 400) {
  const error = new Error(message)
  error.status = status
  return error
}

function maskKey(key) {
  const s = String(key || '')
  if (s.length <= 8) return '••••••••'
  return `${s.slice(0, 4)}••••${s.slice(-4)}`
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      data += chunk
      if (data.length > MAX_BODY) {
        reject(new Error('请求体过大'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

function respond(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function autoTags(title, snippet, category) {
  const text = `${title} ${snippet}`
  const tags = new Set()
  if (category === 'game') tags.add('游戏')
  for (const [tag, re] of TAG_RULES) {
    if (re.test(text)) tags.add(tag)
  }
  return [...tags].slice(0, 6)
}

/** Return 'game' / 'other' when keywords are decisive, otherwise null (use the query bucket). */
function classify(title, snippet) {
  const text = `${title} ${snippet}`
  if (GAME_KEYWORDS.test(text)) return 'game'
  if (OTHER_KEYWORDS.test(text)) return 'other'
  return null
}

/** Estimate a recent timestamp spread across the 5-day window (newest first). */
function estimateDate(nowMs, rank, total) {
  const span = Math.max(1, total - 1)
  const backMs = Math.floor((rank / span) * (WINDOW_DAYS * DAY_MS - 2 * 60 * 60 * 1000))
  return new Date(nowMs - backMs).toISOString()
}

function buildAnalysis(h) {
  const url = h.sources[0]?.url
  const label = h.category === 'game' ? '游戏' : 'ACG/二次元'
  const snippet = h.summary || '详情请见来源链接。'
  return [
    {
      stage: '起因',
      text: `该热点起因可追溯至${label}领域相关动态的集中爆发：${snippet}`,
      url,
    },
    {
      stage: '经过',
      text: `事件在社区、媒体与平台间持续发酵，围绕「${h.title}」的讨论迅速扩散，相关动态成为当前圈内热点。`,
      url,
    },
    {
      stage: '结果',
      text: '截至最近一次检索，该事件仍在持续发展或收尾阶段，最新走向以来源页面最新报道为准。',
      url,
    },
  ]
}

function buildNetizenPoints(h) {
  const domain = h.category === 'game' ? '玩法/内容/更新' : '作品内容与剧情'
  return [
    `事件本身：${h.title} 的来龙去脉与实际影响`,
    `内容层面：围绕${domain}的具体讨论与争议`,
    `各方回应：官方、创作者与玩家/观众群体的态度与后续动作`,
  ]
}

/** Rule-based fallback extended points, shown before the model generates any. */
function buildAiPoints(h) {
  const field = h.category === 'game' ? '游戏产业' : 'ACG 产业'
  return [
    `产业视角：该热点对${field}格局、平台或头部产品的可能影响`,
    `社区视角：玩家/观众社区情绪、舆论走向与潜在的分化`,
    `文化视角：该现象背后的亚文化脉络与社会心理成因`,
    `商业视角：相关方的商业机会、风险与长期价值`,
  ]
}

/** Build the full hotspot record from one search source. */
function buildHotspot(source, category, rank, total, nowMs) {
  const title = safeTitle(source.title || hostnameOf(source.url))
  const snippet = (source.snippet || source.summary || '').trim()
  const hasDate = typeof source.publishedAt === 'string' && source.publishedAt.length > 0
  let publishedAt = new Date(nowMs).toISOString()
  let dateEstimated = true
  if (hasDate) {
    const parsed = Date.parse(source.publishedAt)
    if (!Number.isNaN(parsed)) {
      publishedAt = new Date(parsed).toISOString()
      dateEstimated = false
    }
  }
  if (dateEstimated) publishedAt = estimateDate(nowMs, rank, total)

  const hotspot = {
    id: slug(source.url),
    title,
    summary: snippet,
    detail: snippet,
    publishedAt,
    dateEstimated,
    category,
    tags: autoTags(title, snippet, category),
    sources: [{ url: source.url, title }],
  }
  hotspot.analysis = buildAnalysis(hotspot)
  hotspot.netizenPoints = buildNetizenPoints(hotspot)
  hotspot.aiPoints = buildAiPoints(hotspot)
  return hotspot
}

function composePool(hotspots) {
  const games = hotspots.filter((h) => h.category === 'game')
  const others = hotspots.filter((h) => h.category === 'other')
  const byDate = (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
  games.sort(byDate)
  others.sort(byDate)
  // 70/30 split of the leading board: 7 games + 3 others, then the rest.
  const top = [...games.slice(0, 7), ...others.slice(0, 3)].sort(byDate)
  const rest = [...games.slice(7), ...others.slice(3)].sort(byDate)
  return [...top, ...rest]
}

// ---------------------------------------------------------------------------
// Markdown helpers
// ---------------------------------------------------------------------------
function mdText(text) {
  return String(text || '').replace(/[\[\]()]/g, (ch) => '\\' + ch).replace(/\n/g, ' ')
}

function safeUrl(url) {
  const value = String(url || '')
  return /^https?:\/\//i.test(value) ? value : ''
}

function mdLink(title, url) {
  const safe = safeUrl(url)
  return safe ? `[${mdText(title)}](${safe})` : mdText(title)
}

/** Expand a short discussion-point label into a few sentences of prose. */
function expandViewpoint(hotspot, point) {
  const subject = hotspot.title
  const field = hotspot.category === 'game' ? '游戏' : 'ACG/二次元'
  const brief = hotspot.summary ? hotspot.summary : '该事件的相关动态'
  return [
    `围绕「${subject}」，本文选取讨论点「${point}」展开。`,
    `从可追溯的信息看，${brief}。这一动态之所以在${field}圈层引发关注，与其话题性、参与度和后续走向密切相关，也正因为此，围绕「${point}」的讨论仍有较大展开空间。`,
    `综合来看，「${subject}」的发展过程仍在演进，值得持续观察；而就「${point}」而言，不同立场的观点也将在后续讨论中进一步碰撞与沉淀。`,
  ].join('\n\n')
}

/** Parse model output lines into a short list of discussion points. */
function parsePoints(text) {
  const lines = String(text || '').split(/\r?\n/)
  const points = []
  for (const raw of lines) {
    const line = raw.replace(/^(?:[-*·•]|\d+[.)、])\s*/, '').trim()
    if (line.length < 4 || line.length > 120) continue
    if (!points.includes(line)) points.push(line)
    if (points.length >= 5) break
  }
  return points
}

export function apply(ctx) {
  const dataDir = resolveDataDir()
  const statePath = join(dataDir, 'state.json')
  const cachePath = join(dataDir, 'cache.json')

  let state = { outputDir: join(dataDir, 'drafts'), tags: [], accounts: [] }
  let cache = { hotspots: [], refreshedAt: null, searchError: null }

  async function load() {
    try {
      if (existsSync(statePath)) {
        const parsed = JSON.parse(await readFile(statePath, 'utf8'))
        if (parsed && typeof parsed === 'object') {
          state = {
            outputDir: typeof parsed.outputDir === 'string' && parsed.outputDir ? parsed.outputDir : state.outputDir,
            tags: Array.isArray(parsed.tags) ? parsed.tags : [],
            accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
          }
        }
      }
    } catch (error) {
      ctx.logger?.warn?.('acg-hotspots: cannot read state', error)
    }
    try {
      if (existsSync(cachePath)) {
        const parsed = JSON.parse(await readFile(cachePath, 'utf8'))
        if (parsed && Array.isArray(parsed.hotspots)) {
          cache = { ...cache, hotspots: parsed.hotspots, refreshedAt: parsed.refreshedAt ?? null, searchError: parsed.searchError ?? null }
          // Retroactive dedup: clean any duplicates already persisted in the cache.
          const deduped = dedupeHotspots(cache.hotspots)
          if (deduped.length !== cache.hotspots.length) {
            cache.hotspots = deduped
            await persist()
          }
        }
      }
    } catch (error) {
      ctx.logger?.warn?.('acg-hotspots: cannot read cache', error)
    }
  }

  async function persist() {
    try {
      await mkdir(dataDir, { recursive: true })
      await writeFile(statePath, JSON.stringify(state, null, 2), 'utf8')
      await writeFile(cachePath, JSON.stringify(cache, null, 2), 'utf8')
    } catch (error) {
      ctx.logger?.warn?.('acg-hotspots: cannot persist data', error)
    }
  }

  async function searchBatch(batchIndex) {
    const batch = QUERY_BATCHES[((batchIndex % QUERY_BATCHES.length) + QUERY_BATCHES.length) % QUERY_BATCHES.length]
    const plans = [
      ...batch.game.map((query) => ({ query, category: 'game' })),
      ...batch.other.map((query) => ({ query, category: 'other' })),
    ]
    const sources = []
    let failures = 0
    const CONCURRENCY = 4
    let index = 0
    async function worker() {
      while (index < plans.length) {
        const { query, category } = plans[index++]
        try {
          const result = await ctx.web.search({ query, maxResults: 8 })
          for (const source of result.sources) sources.push({ ...source, category })
        } catch (error) {
          failures += 1
          ctx.logger?.warn?.(`acg-hotspots: search failed for "${query}"`, error)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, plans.length) }, worker))
    return { sources, failures }
  }

  function enabledAccount() {
    return (Array.isArray(state.accounts) ? state.accounts : []).find((a) => a.enabled)
  }

  async function buildPool(sources, nowMs) {
    const account = enabledAccount()
    // Drop sources whose real (non-estimated) timestamp is older than the window.
    const cutoff = nowMs - WINDOW_DAYS * DAY_MS
    const inWindow = sources.filter((source) => {
      if (typeof source.publishedAt !== 'string' || source.publishedAt.length === 0) return true
      const parsed = Date.parse(source.publishedAt)
      if (Number.isNaN(parsed)) return true
      return parsed >= cutoff
    })
    // Cheap URL pre-dedup before the more expensive build/localize steps.
    const seenUrls = new Set()
    const urlDeduped = []
    for (const source of inWindow) {
      const key = urlKey(source.url)
      if (key && seenUrls.has(key)) continue
      if (key) seenUrls.add(key)
      urlDeduped.push(source)
    }
    const hotspots = urlDeduped.map((source, rank) => {
      const title = source.title || ''
      const snippet = source.snippet || source.summary || ''
      const category = classify(title, snippet) ?? source.category
      return buildHotspot(source, category, rank, urlDeduped.length, nowMs)
    })
    // Localize first so title/entity dedup runs on Simplified Chinese.
    await Promise.all(hotspots.map(async (h) => {
      h.title = await localize(h.title, account)
      h.summary = await localize(h.summary, account)
      h.detail = await localize(h.detail, account)
      // Rebuild synthesized Chinese fields so they embed the localized title.
      h.analysis = buildAnalysis(h)
      h.netizenPoints = buildNetizenPoints(h)
      h.aiPoints = buildAiPoints(h)
    }))
    // Dedupe by title and identity phrases, then compose the 70/30 board.
    return composePool(dedupeHotspots(hotspots))
  }

  async function refresh() {
    const now = new Date()
    const nowMs = now.getTime()
    const { sources, failures } = await searchBatch(0)
    const pool = await buildPool(sources, nowMs)
    const searchError = pool.length === 0
      ? (failures > 0
          ? `未能检索到热点：${failures} 组查询失败，请检查网络或网页搜索服务配置。`
          : '未能检索到符合条件的 ACG 圈热点，请稍后重试。')
      : null
    cache = { hotspots: pool, refreshedAt: now.toISOString(), searchError, batchCursor: 1 }
    await persist()
    return snapshot()
  }

  async function loadMore() {
    const nowMs = Date.now()
    const cursor = (typeof cache.batchCursor === 'number' ? cache.batchCursor : 1) % QUERY_BATCHES.length
    const { sources } = await searchBatch(cursor)
    const pool = await buildPool(sources, nowMs)
    const existingIds = new Set((cache.hotspots || []).map((h) => h.id))
    const existingCores = (cache.hotspots || []).map((h) => titleCore(h.title)).filter(Boolean)
    const existingEntities = (cache.hotspots || []).map((h) => hotspotEntities(h))
    const fresh = pool.filter((h) => {
      if (existingIds.has(h.id)) return false
      if (isDuplicateCore(titleCore(h.title), existingCores)) return false
      return !isDuplicateEntities(hotspotEntities(h), existingEntities)
    })
    cache.hotspots = [...(cache.hotspots || []), ...fresh]
    cache.batchCursor = (cursor + 1) % QUERY_BATCHES.length
    await persist()
    return snapshot()
  }

  function snapshot() {
    return {
      outputDir: state.outputDir,
      tags: state.tags,
      hotspots: cache.hotspots,
      refreshedAt: cache.refreshedAt,
      searchError: cache.searchError ?? null,
      accounts: (Array.isArray(state.accounts) ? state.accounts : []).map((a) => ({
        id: a.id,
        name: a.name,
        model: a.model,
        enabled: !!a.enabled,
        apiKeyMasked: maskKey(a.apiKey),
      })),
    }
  }

  function findByHotspot(id) {
    return cache.hotspots.find((h) => h.id === id)
  }

  /**
   * Fetch netizen discussion / reaction snippets for one hotspot through
   * follow-up web searches. Results are cached on the hotspot record.
   */
  async function getDiscussion(id) {
    const hotspot = findByHotspot(id)
    if (!hotspot) throw httpError('未找到该热点', 404)
    if (Array.isArray(hotspot.discussion) && hotspot.discussion.length > 0) {
      return { discussion: hotspot.discussion }
    }
    const key = queryKey(hotspot.title)
    const queries = key
      ? [`${key} 网友 评论 讨论`, `${key} 玩家 反应 热议`, `${key} 网友 怎么看`]
      : []
    const points = []
    for (const q of queries) {
      try {
        const result = await ctx.web.search({ query: q, maxResults: 5 })
        for (const s of result.sources) {
          const text = (s.snippet || s.summary || '').trim()
          if (!text) continue
          points.push({ text: text.slice(0, 220), url: s.url, title: s.title || hostnameOf(s.url) })
        }
      } catch (error) {
        ctx.logger?.warn?.(`acg-hotspots: discussion search failed for "${q}"`, error)
      }
    }
    // Deduplicate by URL, cap the result, and localize the snippet text.
    const seen = new Set()
    const selected = points.filter((p) => {
      const key = urlKey(p.url)
      if (key && seen.has(key)) return false
      if (key) seen.add(key)
      return true
    }).slice(0, 8)
    const account = (Array.isArray(state.accounts) ? state.accounts : []).find((a) => a.enabled)
    const discussion = await Promise.all(selected.map(async (p) => ({
      ...p,
      text: await localize(p.text, account),
    })))
    hotspot.discussion = discussion
    await persist()
    return { discussion }
  }

  // -------------------------------------------------------------------------
  // DeepSeek account helpers (direct API calls using the account's API key)
  // -------------------------------------------------------------------------
  async function listDeepseekModels(apiKey) {
    const res = await fetch(`${DEEPSEEK_BASE}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw httpError(`获取模型失败（HTTP ${res.status}）：${body.slice(0, 120)}`)
    }
    const data = await res.json()
    const models = (Array.isArray(data && data.data) ? data.data : [])
      .map((m) => ({ id: m.id }))
      .filter((m) => typeof m.id === 'string' && m.id.length > 0)
    if (models.length === 0) throw httpError('该 API Key 未返回任何可用模型')
    return { models }
  }

  async function chatCompletion(apiKey, model, system, user) {
    const res = await fetch(`${DEEPSEEK_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: 800,
        stream: false,
      }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`模型调用失败（HTTP ${res.status}）：${body.slice(0, 200)}`)
    }
    const data = await res.json()
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content
    if (typeof content !== 'string' || !content.trim()) throw new Error('模型未返回内容')
    return content
  }

  /** Localize display text to Simplified Chinese: deterministic for CJK, model for foreign text. */
  async function localize(text, account) {
    const s = String(text || '').trim()
    if (!s) return s
    if (needsModelTranslation(s)) {
      if (!account) return s
      try {
        const out = await chatCompletion(account.apiKey, account.model, '你是翻译助手，请将输入翻译成简体中文，只输出译文，不要任何解释。', s)
        return (out || '').trim() || s
      } catch { return s }
    }
    return tradToSimp(s)
  }

  /**
   * Generate extended discussion points for one hotspot with the enabled
   * account's model. Results are cached on the hotspot; a failure returns an
   * empty list plus a message so the UI can fall back to the rule-based points.
   */
  async function generateAiPoints(id) {
    const hotspot = findByHotspot(id)
    if (!hotspot) throw httpError('未找到该热点', 404)
    if (Array.isArray(hotspot.aiGenerated) && hotspot.aiGenerated.length > 0) {
      return { points: hotspot.aiGenerated }
    }
    const account = (Array.isArray(state.accounts) ? state.accounts : []).find((a) => a.enabled)
    if (!account) {
      return { points: [], error: '尚未配置启用的账号：请先在首页「设置」中添加并启用一个账号。' }
    }
    const categoryLabel = hotspot.category === 'game' ? '游戏' : '其他 / 二次元'
    const tagsLine = (hotspot.tags || []).length > 0 ? hotspot.tags.join('、') : '无'
    const summary = (hotspot.summary || hotspot.detail || '').trim()
    const system = '你是一名 ACG 内容编辑，负责为热点事件提炼可讨论、可延伸的论点。请始终使用简体中文回答。'
    const user = [
      '请基于下面的 ACG 圈热点，给出 4 个可以进一步讨论或延伸的论点。',
      '每个论点一句话，用简体中文，直接输出，每行一个，以“- ”开头，不要编号、不要标题、不要多余解释。',
      '',
      `热点标题：${hotspot.title}`,
      `分类：${categoryLabel}`,
      `标签：${tagsLine}`,
      `简介：${summary || '（无）'}`,
    ].join('\n')
    try {
      const text = await chatCompletion(account.apiKey, account.model, system, user)
      const points = parsePoints(text)
      if (points.length === 0) throw new Error('模型返回内容无法解析出论点')
      hotspot.aiGenerated = points
      await persist()
      return { points }
    } catch (error) {
      ctx.logger?.warn?.('acg-hotspots: ai points generation failed', error)
      return { points: [], error: error instanceof Error ? error.message : String(error) }
    }
  }

  function normalizeTag(tag) {
    const value = String(tag || '').trim()
    if (!value) throw httpError('标签不能为空')
    if (value.length > 16) throw httpError('标签过长（最多 16 字）')
    return value
  }

  async function generateDraft(id, point) {
    const hotspot = findByHotspot(id)
    if (!hotspot) throw httpError('未找到该热点', 404)
    const dir = state.outputDir
    await mkdir(dir, { recursive: true })
    const date = new Date()
    const stamp = `${date.toISOString().slice(0, 19).replace(/[-:T]/g, '')}-${randomUUID().slice(0, 6)}`
    const filename = `${safeTitle(hotspot.title).slice(0, 40)}-${stamp}.md`
    const categoryLabel = hotspot.category === 'game' ? '游戏' : '其他 / 二次元'
    const tagsLine = (hotspot.tags || []).length > 0 ? hotspot.tags.join('、') : '无'

    const chain = hotspot.analysis || []

    const markdown = [
      `# ${hotspot.title}`,
      '',
      `> 分类：${categoryLabel} ｜ 标签：${tagsLine} ｜ 生成时间：${date.toLocaleString('zh-CN')}`,
      '',
      '## 一、热点事件全发展经过',
      '',
      ...chain.flatMap((node) => [
        `### ${node.stage}`,
        '',
        node.text,
        '',
        `（来源：${mdLink(hotspot.title, node.url)}）`,
        '',
      ]),
      '## 二、观点',
      '',
      `**选定的讨论点：** ${point}`,
      '',
      expandViewpoint(hotspot, point),
      '',
      '## 参考链接',
      '',
      ...(hotspot.sources || []).map((s) => `- ${mdLink(s.title || s.url, s.url)}`),
      '',
      '---',
      '',
      '*本文初稿由「ACG圈热点追踪」插件自动生成。*',
      '',
    ].join('\n')

    const path = join(dir, filename)
    await writeFile(path, markdown, 'utf8')
    return { path, filename }
  }

  const service = {
    async getState() {
      return snapshot()
    },
    async refresh() {
      return refresh()
    },
    async loadMore() {
      return loadMore()
    },
    async setOutputDir({ dir }) {
      const target = String(dir || '').trim()
      if (!target) throw httpError('目录不能为空')
      try {
        await mkdir(target, { recursive: true })
      } catch (error) {
        throw httpError(`无法访问目录：${error instanceof Error ? error.message : String(error)}`)
      }
      state.outputDir = target
      await persist()
      return snapshot()
    },
    async addTag({ tag }) {
      const value = normalizeTag(tag)
      if (!Array.isArray(state.tags)) state.tags = []
      if (!state.tags.includes(value)) state.tags = [...state.tags, value]
      await persist()
      return snapshot()
    },
    async removeTag({ tag }) {
      const value = String(tag || '').trim()
      state.tags = (Array.isArray(state.tags) ? state.tags : []).filter((t) => t !== value)
      for (const h of cache.hotspots) h.tags = (h.tags || []).filter((t) => t !== value)
      await persist()
      return snapshot()
    },
    async attachTag({ hotspotId, tag }) {
      const value = normalizeTag(tag)
      const hotspot = findByHotspot(hotspotId)
      if (!hotspot) throw httpError('未找到该热点', 404)
      if (!Array.isArray(hotspot.tags)) hotspot.tags = []
      if (!hotspot.tags.includes(value)) hotspot.tags = [...hotspot.tags, value]
      if (!Array.isArray(state.tags)) state.tags = []
      if (!state.tags.includes(value)) state.tags = [...state.tags, value]
      await persist()
      return snapshot()
    },
    async detachTag({ hotspotId, tag }) {
      const hotspot = findByHotspot(hotspotId)
      if (!hotspot) throw httpError('未找到该热点', 404)
      hotspot.tags = (hotspot.tags || []).filter((t) => t !== tag)
      await persist()
      return snapshot()
    },
    async getDiscussion({ hotspotId }) {
      return getDiscussion(hotspotId)
    },
    async listModels({ apiKey }) {
      return listDeepseekModels(String(apiKey || '').trim())
    },
    async addAccount({ name, apiKey, model }) {
      const accountName = String(name || '').trim()
      const key = String(apiKey || '').trim()
      const modelId = String(model || '').trim()
      if (!accountName) throw httpError('请填写账号名称')
      if (!key) throw httpError('请填写 API Key')
      if (!modelId) throw httpError('请先获取并选择模型')
      if (!Array.isArray(state.accounts)) state.accounts = []
      const account = { id: randomUUID(), name: accountName, apiKey: key, model: modelId, enabled: true }
      state.accounts = [...state.accounts.filter((a) => a.id !== account.id), account]
        .map((a) => ({ ...a, enabled: a.id === account.id }))
      await persist()
      return snapshot()
    },
    async setAccountEnabled({ id }) {
      if (!Array.isArray(state.accounts)) state.accounts = []
      const target = state.accounts.find((a) => a.id === id)
      if (!target) throw httpError('未找到该账号', 404)
      state.accounts = state.accounts.map((a) => ({ ...a, enabled: a.id === id }))
      await persist()
      return snapshot()
    },
    async removeAccount({ id }) {
      state.accounts = (Array.isArray(state.accounts) ? state.accounts : []).filter((a) => a.id !== id)
      await persist()
      return snapshot()
    },
    async generateAiPoints({ hotspotId }) {
      return generateAiPoints(hotspotId)
    },
    async generateDraft({ hotspotId, point }) {
      const value = String(point || '').trim()
      if (!value) throw httpError('请选择一个讨论点')
      return generateDraft(hotspotId, value)
    },
  }

  const ready = load()

  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'exact',
      path: ROUTE,
      auth: 'required',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            respond(res, 405, { ok: false, error: '仅支持 POST' })
            return
          }
          await ready
          const raw = await readBody(req)
          let payload
          try {
            payload = JSON.parse(raw || '{}')
          } catch {
            respond(res, 400, { ok: false, error: '无效的 JSON 请求体' })
            return
          }
          const { method, params } = payload
          const fn = Object.hasOwn(service, method) ? service[method] : undefined
          if (typeof fn !== 'function') {
            respond(res, 400, { ok: false, error: `未知方法：${String(method)}` })
            return
          }
          const data = await fn(params || {})
          respond(res, 200, { ok: true, data })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const status = error && typeof error.status === 'number' ? error.status : 500
          if (status >= 500) ctx.logger?.warn?.('acg-hotspots: rpc failed', error)
          respond(res, status, { ok: false, error: message })
        }
      },
    })
    return dispose
  }, 'acg-hotspots: rpc route')
}

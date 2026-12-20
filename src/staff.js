// ログインできる「店舗と名字」の組み合わせ（2026-12 シフト表より。オーナー指示 2026-12-20）
// 名字と店舗がセットにならない場合はログインできない
export const STAFF = {
  '池下': ['齊藤', '古川', '竹本'],
  '名駅': ['後藤', '北島', '髙橋', '橋口'],
  '栄': ['長島', '北村'],
  '森地下': ['水上', '長谷川'],
  '星が丘': ['森', '浅野', '小林'],
  '四日市': ['小林', '桝谷', '岡田'],
  '堺': ['西手', '瀬川', '六門'],
  '横浜': ['滝沢', '大竹'],
};
// 異体字・空白のゆれをそろえる（髙→高、齊・齋・斉→斎、﨑→崎 など）
export const norm = s => String(s || '').normalize('NFKC').replace(/[\s　]/g, '')
  .replace(/髙/g, '高').replace(/[齊齋斉]/g, '斎').replace(/﨑/g, '崎').replace(/邊|邉/g, '辺').replace(/澤/g, '沢').replace(/瀨/g, '瀬');
export function checkStaff(name, store) {
  const list = STAFF[store];
  if (!list) return null;
  const n = norm(name);
  return list.find(x => norm(x) === n) || null;
}

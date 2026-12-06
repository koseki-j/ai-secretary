// 朝のお知らせ用：カレンダー（今日・1週間）・未読メール・TODOを取得してUTF-8ファイルに書く（送信はしない）
// 使い方: node tools/morning_data.js <出力ファイル>
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const { generateMorning } = require('../src/briefing');
(async () => {
  const out = process.argv[2] || 'morning_data.txt';
  const parts = await generateMorning();
  fs.writeFileSync(out, parts.join('\n\n=====\n\n'), 'utf8');
  console.log('ok', out);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });

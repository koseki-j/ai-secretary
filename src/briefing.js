require('dotenv').config();
const { GoogleCalendarClient } = require('./calendar');
const { GmailClient } = require('./gmail');
const todo = require('./todo');
const { LineClient, formatCalendarEvents } = require('./line');

const WEEKDAY_JA = ['日', '月', '火', '水', '木', '金', '土'];

function jstNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Tokyo' }));
}

function dateLabel(d) {
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAY_JA[d.getDay()]}）`;
}

function toDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatTime(isoStr) {
  if (!isoStr || isoStr.length <= 10) return '';
  return new Date(isoStr).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hour12: false });
}

// 予定リストを1メッセージに整形
function buildScheduleMsg(label, events) {
  const lines = [`📅 ${label}（${events.length}件）`, '━━━━━━━━━━'];
  if (events.length === 0) {
    lines.push('予定はありません');
  } else {
    for (const e of events) {
      const s = formatTime(e.start);
      const en = formatTime(e.end);
      lines.push(s && en ? `${s}〜${en} ${e.title}` : e.title);
    }
  }
  return lines.join('\n');
}

// 1週間予定（日付ごとグループ）
function buildWeekMsg(events, fromLabel) {
  const lines = [`📅 ${fromLabel}からの1週間（${events.length}件）`, '━━━━━━━━━━'];
  if (events.length === 0) {
    lines.push('予定はありません');
    return lines.join('\n');
  }
  const groups = {};
  for (const e of events) {
    // all-dayはdate文字列(10文字)をそのまま使用、timed eventsはJSTに変換してからslice
    const raw = e.start || '';
    const key = raw.length <= 10
      ? raw
      : new Date(raw).toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
    if (!groups[key]) groups[key] = [];
    groups[key].push(e);
  }
  for (const key of Object.keys(groups).sort()) {
    // 正午JST(03:00 UTC)で曜日計算→UTC環境でも日付ずれが起きない
    const d = new Date(`${key}T12:00:00+09:00`);
    const mm = parseInt(key.slice(5, 7));
    const dd = parseInt(key.slice(8, 10));
    lines.push(`${mm}月${dd}日（${WEEKDAY_JA[d.getDay()]}）`);
    for (const e of groups[key]) {
      const s = formatTime(e.start);
      const en = formatTime(e.end);
      lines.push(`  ${s && en ? `${s}〜${en} ` : ''}${e.title}`);
    }
  }
  return lines.join('\n');
}

// 未読メールメッセージ
const EXCLUDE_REAL_ESTATE =
  '-subject:(物件紹介 OR 新着物件 OR 物件情報 OR 不動産情報 OR 賃貸物件 OR 売買物件 OR マンション情報 OR "物件のご紹介" OR "新着のご案内" OR "おすすめ物件" OR "物件特集" OR テラスハウス OR アパート OR 利回り OR 満室 OR 空室 OR 戸数 OR 収益物件 OR 投資物件)' +
  ' -from:(homes.co.jp OR suumo.jp OR athome.co.jp OR chintai.com OR realestate)';

// 広告・メルマガを外す（Gmailのプロモーション/ソーシャル＋よく来る広告元）
const EXCLUDE_ADS =
  ' -category:promotions -category:social -category:forums' +
  ' -from:(temu.com OR rakumachi.jp OR kenbiya.com OR greenfunding.jp OR noreply@rakuten.co.jp)';

async function buildMailMsg(gmailClient) {
  try {
    // 多めに取り、配信停止リンク付き（メルマガ・広告）を除いて上から5件
    const all = await gmailClient.listUnread(25, `in:inbox is:unread ${EXCLUDE_REAL_ESTATE}${EXCLUDE_ADS}`);
    const emails = all.filter(e => !e.isList).slice(0, 5);
    if (!emails.length) return '📧 未読メール（受信ボックス）\n━━━━━━━━━━\nなし';
    const nums = ['①','②','③','④','⑤'];
    const lines = [`📧 未読メール（${emails.length}件）`, '━━━━━━━━━━'];
    emails.forEach((e, i) => {
      const sender = e.from.replace(/<.*>/, '').trim().replace(/"/g, '') || e.from;
      lines.push(`${nums[i] || `${i+1}.`} ${sender}「${e.subject}」`);
    });
    return lines.join('\n');
  } catch (e) {
    console.error('[briefing] メール取得エラー:', e.message);
    return `📧 未読メール: 取得失敗\n（${e.message}）`;
  }
}

// TODOメッセージ
async function buildTodoMsg() {
  try {
    const items = await todo.list('pending');
    return await todo.formatList(items);
  } catch (e) {
    console.error('[briefing] TODO取得エラー:', e.message);
    return `📋 TODO: 取得失敗\n（${e.message}）`;
  }
}

// ── 支払いの期日（カレンダーから拾って先頭で目立たせる）──
const PAYMENT_WORDS = /固定資産税|納期|納付|支払|引落|引き落とし|振込|返済|保険料|更新料|請求|税/;
async function buildPaymentMsg(cal, todayStr, days = 30) {
  try {
    const events = (await cal.listEvents(todayStr, days)).filter(e => PAYMENT_WORDS.test(e.title || ''));
    const lines = [`💴【支払いの期日】${days}日以内`];
    if (!events.length) { lines.push('なし'); return lines.join('\n'); }
    const today = new Date(todayStr + 'T00:00:00+09:00');
    for (const e of events) {
      const ds = (e.start || '').slice(0, 10);
      const d = new Date(ds + 'T00:00:00+09:00');
      const left = Math.round((d - today) / 86400000);
      const jd = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Tokyo' }));
      const mark = left <= 0 ? '🔴今日' : left <= 3 ? `🔴あと${left}日` : left <= 7 ? `🟡あと${left}日` : `あと${left}日`;
      lines.push(`${mark}　${jd.getMonth() + 1}/${jd.getDate()}（${WEEKDAY_JA[jd.getDay()]}）${e.title}`);
    }
    return lines.join('\n');
  } catch (e) {
    console.error('[briefing] 支払い期日の取得エラー:', e.message);
    return '💴【支払いの期日】取得失敗';
  }
}

// ── 不動産系のメールに、指定した地域名が出てきたら知らせる（直近1日、既読・未読とも）
//    地域名は環境変数 REAL_ESTATE_AREA（未設定ならこの欄は出さない）。
//    追加で見る送信元ドメインは REAL_ESTATE_EXTRA_FROM（「a.jp OR b.org」の形）。
const REAL_ESTATE_FROM = 'kenbiya.com OR rakumachi.jp OR homes.co.jp OR suumo.jp OR athome.co.jp OR chintai.com OR realestate';
const REAL_ESTATE_SUBJECT = '物件 OR アパート OR 戸建 OR 一棟 OR 利回り OR 収益 OR 売買 OR 不動産 OR マンション OR 土地';
async function buildAreaRealEstateMsg(gmailClient) {
  const area = (process.env.REAL_ESTATE_AREA || '').trim();
  if (!area) return '';
  const label = `🏠【不動産メールの${area}】`;
  try {
    const extra = (process.env.REAL_ESTATE_EXTRA_FROM || '').trim();
    const from = extra ? `${REAL_ESTATE_FROM} OR ${extra}` : REAL_ESTATE_FROM;
    const q = `${area} newer_than:1d -from:me (from:(${from}) OR subject:(${REAL_ESTATE_SUBJECT}))`;
    const mails = await gmailClient.listUnread(10, q);
    if (!mails.length) return `${label}なし`;
    const lines = [`${label}⭐あり⭐`];
    for (const m of mails) {
      const sender = (m.from || '').replace(/<.*>/, '').trim().replace(/"/g, '');
      lines.push(`・${sender}「${(m.subject || '').replace(/^【[^】]*】物件紹介メール\s*/, '')}」`);
    }
    return lines.join('\n');
  } catch (e) {
    console.error('[briefing] 不動産メール（地域）の取得エラー:', e.message);
    return `${label}取得失敗`;
  }
}

// ── 朝8時ブリーフィング ──────────────────────
async function generateMorning() {
  const cal = new GoogleCalendarClient();
  const gmail = new GmailClient();
  const now = jstNow();

  const todayStr = toDateStr(now);
  const [todayEvents, weekEvents] = await Promise.allSettled([
    cal.listEvents(todayStr, 1),
    cal.listEvents(todayStr, 7),
  ]).then(r => r.map(x => x.value || []));

  return [
    [`おはようございます☀️\n${dateLabel(now)}の朝のお知らせです。`, await buildPaymentMsg(cal, todayStr), await buildAreaRealEstateMsg(gmail)].filter(Boolean).join('\n\n'),
    buildScheduleMsg(`本日 ${dateLabel(now)}`, todayEvents),
    buildWeekMsg(weekEvents, dateLabel(now)),
    await buildMailMsg(gmail),
    await buildTodoMsg(),
  ];
}

// ── 夜20時ブリーフィング ─────────────────────
async function generateEvening() {
  const cal = new GoogleCalendarClient();
  const gmail = new GmailClient();
  const now = jstNow();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const tomorrowStr = toDateStr(tomorrow);
  const [tomorrowEvents, weekEvents] = await Promise.allSettled([
    cal.listEvents(tomorrowStr, 1),
    cal.listEvents(tomorrowStr, 7),
  ]).then(r => r.map(x => x.value || []));

  return [
    `🌙 ${dateLabel(now)} 夜のブリーフィングです。`,
    buildScheduleMsg(`明日 ${dateLabel(tomorrow)}`, tomorrowEvents),
    buildWeekMsg(weekEvents, dateLabel(tomorrow)),
    await buildMailMsg(gmail),
    await buildTodoMsg(),
  ];
}

// ── GitHub Actions / 単体実行エントリーポイント ──
async function run() {
  const lineClient = new LineClient();
  const type = process.argv[2] || 'morning';

  // トークン健全性チェック（ブリーフィング実行前に警告）
  try {
    const { checkTokenHealth } = require('./lib/google_auth');
    const health = checkTokenHealth();
    if (!health.healthy) {
      console.error(`[briefing] ⚠️ トークン異常: ${health.message}`);
      // LINEでも警告通知
      await lineClient.pushMessages([
        `🚨 Google認証トークン警告\n\n${health.message}`
      ]);
    } else if (health.daysLeft !== null && health.daysLeft < 3) {
      console.warn(`[briefing] ⚠️ ${health.message}`);
      await lineClient.pushMessages([
        `⚠️ Google認証トークン注意\n\n${health.message}`
      ]);
    }
  } catch (healthErr) {
    console.error('[briefing] トークンヘルスチェック失敗:', healthErr.message);
  }

  const messages = type === 'evening' ? await generateEvening() : await generateMorning();
  await lineClient.pushMessages(messages);
  console.log(`[briefing] ${type} 送信完了`);
}

// ── TODOリマインダー（期限3日前・前日・当日 7:00）──────
async function sendTodoReminders(lineClient) {
  const now = jstNow();
  const todayStr = toDateStr(now);

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = toDateStr(tomorrow);

  const in3 = new Date(now);
  in3.setDate(in3.getDate() + 3);
  const in3Str = toDateStr(in3);

  let items;
  try {
    items = await todo.list('pending');
  } catch (e) {
    console.error('[reminder] todo.list error:', e.message);
    return;
  }

  for (const t of items) {
    if (!t.due_date) continue;
    let label = null;
    if (t.due_date === todayStr)     label = `⏰ 今日が期限です！`;
    else if (t.due_date === tomorrowStr) label = `📅 明日が期限です`;
    else if (t.due_date === in3Str)      label = `🔔 3日後が期限です`;
    if (!label) continue;

    const msg = `${label}\n📋 ${t.title}\n期限: ${t.due_date.slice(5).replace('-', '/')}`;
    try {
      await lineClient.pushMessage(msg);
      console.log(`[reminder] 送信: ${t.title} (${t.due_date})`);
    } catch (e) {
      console.error(`[reminder] 送信失敗: ${t.title}:`, e.message);
    }
  }
}


if (require.main === module) {
  run().catch(async err => {
    console.error(err);
    // INVALID_GRANT 発生時はLINEで緊急通知
    if (String(err.message).includes('INVALID_GRANT') || err.code === 'INVALID_GRANT') {
      try {
        const emergencyLine = new LineClient();
        await emergencyLine.pushMessages([
          '🚨【要対応】Googleトークンが失効しました\n\n' +
          '【恒久修正】Google Cloud Console > OAuth同意画面\n' +
          '→ 公開ステータスを「本番」に変更\n' +
          '（テストモードでは7日で自動失効します）\n\n' +
          '【応急処置】node tools/setup.js を再実行し、\n' +
          'GitHub SecretsとRenderの\n' +
          'RENDER_GOOGLE_TOKEN_JSONを両方更新してください'
        ]);
      } catch (_) { /* 通知失敗は無視 */ }
    }
    process.exit(1);
  });
}

module.exports = { generateMorning, generateEvening, sendTodoReminders };

// Ends each question from the watch, so the Dot can answer for a small screen.
const WATCH_MARK = '⌚';

// An Intelligent UI answer arrives as a post: a component, its data, and the same in Markdown.
function posts(content) {
  return (content.attachments || []).filter(item => item.type === 'post')
    .reduce((all, item) => all.concat(item.messages || []), [])
    .map(message => Object.assign({parts: (message.content || {}).parts}, message.metadata));
}

function postText(post) {
  if (post.model_dil_v2) return post.model_dil_v2.fallbackMarkdown || '';
  if (post.genui_components) return '';
  return (post.parts || []).filter(part => typeof part === 'string').join('\n');
}

// Protect punctuation from the formatting rules. The watch cannot display NUL, so use it as a delimiter.
function literal(text) {
  return text.replace(/[!-/:-@[-`{-~]/g, letter => '\0' + letter.charCodeAt(0) + '\0');
}

function rows(attachments) {
  const result = [];
  for (const post of attachments) {
    const data = (post.model_dil_v2 || {}).appData || {};
    const components = (data.opGenui || {}).componentResults || {};
    for (const id of Object.keys(components)) {
      const state = components[id].state || {};
      for (const item of state.items || []) {
        if (!item.title) continue;
        const detail = item.subtitle || item.description || '';
        result.push({title: item.title, detail, emoji: item.emoji || ''});
      }
    }
  }
  return result;
}

// Suggested replies, until one of them is picked.
function choices(message) {
  const picker = (message.message_metadata || {}).option_picker || {};
  return picker.selected == null && picker.options || [];
}

function plainText(content, attachments) {
  if (!content) return '';
  if (content.elicitation) {
    const params = content.elicitation.params || {};
    return ((params.message || '') + '\n\n(Answer this in ChatGPT)').trim();
  }
  const text = [content.text || ''].concat(attachments.map(postText)).join('\n').replace(/\0/g, '')
    .replace(/^(?:( *(?:[*+-]|\d+[.)]) +)| *)(`{3,})[^`\n]*\n([\s\S]*?)(?:^ *\2.*$\n?|(?![\s\S]))/gm,
      (_, marker, fence, code) => (marker || '') + literal(code))
    .replace(/\\([!-/:-@[-`{-~])|`+(?:([^`\n]+)`+)?/g, (match, escaped, code) => literal(escaped || code || match))
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^( *)[*-]\s+/gm, '$1• ')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\*([^*\s](?:[^*\n]*[^*\s])?)\*/g, '$1')
    .replace(/\0(\d+)\0/g, (_, code) => String.fromCharCode(Number(code)))
    .trim();
  if (!text && content.attachments && content.attachments.length) return '(Attachment in ChatGPT)';
  return text;
}

function withoutMark(text) {
  return text.replace(/\s*⌚\ufe0f?$/, '') || text;
}

function inOrder(messages) {
  return messages.slice().sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

function latest(ordered) {
  const last = ordered[ordered.length - 1];
  return last ? last.id : '';
}

// Reactions belong to the original message. Only the Dot's reaction to a
// human message can acknowledge one of our questions.
function interaction(message, dotMember) {
  if (!message.id || message.deleted_at || message.account_user_id === dotMember) return;
  const map = message.reactions;
  if (map != null && (typeof map !== 'object' || Array.isArray(map))) return;
  const emoji = map && map[dotMember];
  if (emoji != null && (typeof emoji !== 'string' || /[\x00-\x1f]/.test(emoji))) return;
  return {id: message.id, request: message.request_id, createdAt: message.created_at,
    reaction: emoji || ''};
}

function turns(ordered, dotMember) {
  const result = [];
  for (const message of ordered) {
    if (!message.id || message.deleted_at) continue;
    const attachments = posts(message.content || {});
    const plain = plainText(message.content, attachments);
    if (!plain) continue;
    const mine = message.account_user_id !== dotMember;
    const text = mine ? withoutMark(plain) : plain;
    const time = Math.floor(Date.parse(message.created_at) / 1000);
    const turn = {id: message.id, mine, text, time, options: choices(message)};
    const details = interaction(message, dotMember);
    if (details && details.reaction) turn.reaction = details.reaction;
    const items = rows(attachments);
    if (items.length) turn.rows = items;
    result.push(turn);
  }
  return result;
}

function changes(items, sent, dotMember) {
  return {
    interactions: items.map(item => interaction(item, dotMember)).filter(Boolean),
    deleted: items.filter(item => item.id && item.deleted_at).map(item => item.id),
    receipts: items.filter(item => item.id && !item.deleted_at && sent.has(item.request_id))
      .map(item => ({request: item.request_id, id: item.id}))
  };
}

function history(items, dotMember, size, limit, sent = new Set()) {
  // The follower owns everything from the first local send onward.
  const sorted = inOrder(items);
  const local = sorted.findIndex(item => sent.has(item.request_id));
  const ordered = local < 0 ? sorted : sorted.slice(0, local);
  const all = turns(ordered, dotMember);
  const recent = all.slice(-size);
  const first = recent[0] || sorted[0];
  const oldest = first ? first.id : '';
  return Object.assign(changes(sorted, sent, dotMember), {
    oldest,
    latest: latest(ordered),
    more: !!oldest && (all.length > size || items.length === limit),
    turns: recent.reverse()
  });
}

function updates(items, dotMember, sent) {
  const ordered = inOrder(items);
  // Keep the receipts for local sends without echoing the messages.
  const others = ordered.filter(item => !sent.has(item.request_id));
  return Object.assign(changes(ordered, sent, dotMember), {
    order: ordered.map(item => item.id).filter(Boolean),
    turns: turns(others, dotMember),
    latest: latest(ordered)
  });
}

function sameContent(a, b) {
  return a.mine === b.mine && a.text === b.text && (a.reaction || '') === (b.reaction || '') &&
    JSON.stringify(a.options) === JSON.stringify(b.options) &&
    JSON.stringify(a.rows) === JSON.stringify(b.rows);
}

module.exports = {history, updates, interaction, sameContent, WATCH_MARK};

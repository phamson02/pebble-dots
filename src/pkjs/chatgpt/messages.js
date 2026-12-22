// Ends each question from the watch, so the Dot can answer for a small screen.
const WATCH_MARK = '⌚';

// An Intelligent UI answer arrives as a post: a component, its data, and the same in Markdown.
function posts(content) {
  return (content.attachments || []).filter(item => item.type === 'post')
    .reduce((all, item) => all.concat(item.messages || []), [])
    .map(message => Object.assign({parts: (message.content || {}).parts}, message.metadata));
}

function postText(post) {
  if (post.model_dil_v2) return unescape(post.model_dil_v2.fallbackMarkdown || '');
  if (post.genui_components) return '';
  return (post.parts || []).filter(part => typeof part === 'string').join('\n');
}

function unescape(markdown) { return markdown.replace(/\\([!-/:-@[-`{-~])/g, '$1'); }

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
  const text = [content.text || ''].concat(attachments.map(postText)).join('\n')
    .replace(/^ *```.*$\n?/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^( *)[*-]\s+/gm, '$1• ')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\*([^*\s](?:[^*\n]*[^*\s])?)\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\0/g, '').trim();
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
    const items = rows(attachments);
    if (items.length) turn.rows = items;
    result.push(turn);
  }
  return result;
}

function changes(items, sent) {
  return {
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
  return Object.assign(changes(sorted, sent), {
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
  return Object.assign(changes(ordered, sent), {
    turns: turns(others, dotMember),
    latest: latest(ordered)
  });
}

function sameContent(a, b) {
  return a.mine === b.mine && a.text === b.text &&
    JSON.stringify(a.options) === JSON.stringify(b.options) &&
    JSON.stringify(a.rows) === JSON.stringify(b.rows);
}

module.exports = {history, updates, sameContent, WATCH_MARK};

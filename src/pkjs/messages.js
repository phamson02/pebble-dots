const PAGE_SIZE = 6;

function plainText(content) {
  if (!content) return '';
  if (content.elicitation) {
    const params = content.elicitation.params || {};
    return ((params.message || '') + '\n\n(Answer this in ChatGPT)').trim();
  }
  const text = (content.text || '')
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

function turns(messages, dotMember) {
  const result = [];
  const ordered = messages.slice().sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  for (const message of ordered) {
    if (!message.id || message.deleted_at) continue;
    const text = plainText(message.content);
    if (!text) continue;
    const mine = message.account_user_id !== dotMember;
    const last = result[result.length - 1];
    if (last && last.mine === mine) last.text += (mine ? '\n\n' : '\n') + text;
    else result.push({id: message.id, mine, text});
  }
  return result;
}

function history(items, dotMember, limit) {
  const all = turns(items, dotMember);
  const recent = all.slice(-PAGE_SIZE);
  const oldest = recent.length ? recent[0].id : '';
  return {
    oldest,
    more: !!oldest && (all.length > PAGE_SIZE || items.length === limit),
    turns: recent.reverse()
  };
}

function answer(items, dotMember) {
  return turns(items, dotMember).filter(turn => !turn.mine).map(turn => turn.text).join('\n\n');
}

module.exports = {history, answer};

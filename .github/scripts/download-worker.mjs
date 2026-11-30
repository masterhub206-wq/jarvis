function assertPayload(value) {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid job payload.');
  }

  if (!/^[0-9a-f-]{36}$/i.test(String(value.jobId || ''))) {
    throw new Error('Invalid job id.');
  }

  const jid = String(value.targetJid || '').trim();

  const validWhatsAppJid =
    /^\d{8,16}@s\.whatsapp\.net$/.test(jid) ||
    /^\d{5,25}-\d{5,25}@g\.us$/.test(jid) ||
    /^\d{5,25}@lid$/.test(jid);

  if (!validWhatsAppJid) {
    throw new Error('Unsupported WhatsApp destination.');
  }

  if (!Array.isArray(value.links) ||
      value.links.length < 1 ||
      value.links.length > 8) {
    throw new Error('Invalid download options.');
  }

  for (const item of value.links) {
    if (
      !item ||
      typeof item.label !== 'string' ||
      typeof item.url !== 'string'
    ) {
      throw new Error('Invalid download option.');
    }

    validateUrlShape(item.url);
  }

  if (!DELIVERY_BASE.startsWith('https://') || !DELIVERY_TOKEN) {
    throw new Error('Railway delivery secrets are not configured.');
  }

  return {
    ...value,
    targetJid: jid
  };
}

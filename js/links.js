export const defaultLinks = {
  "steam": {
    "url": "https://steamcommunity.com/id/Drgshrughina/",
    "icon": "🎮",
    "title": "Steam",
    "description": "добавляйся в друзья",
    "order": 0,
    "visible": true
  },
  "tg": {
    "url": "https://t.me/rug0_1",
    "icon": "✈️",
    "title": "Telegram",
    "description": "пиши, отвечу",
    "order": 1,
    "visible": true
  },
  "ig": {
    "url": "https://www.instagram.com/dragoshmeau/",
    "icon": "📸",
    "title": "Instagram",
    "description": "фоточки",
    "order": 2,
    "visible": true
  },
  "tiktok": {
    "url": "https://www.tiktok.com/@ram3spublic?_r=1&_t=ZS-9BtwFSj1mcu",
    "icon": "🎵",
    "title": "TikTok",
    "description": "посмотри мои видео",
    "order": 3,
    "visible": true
  },
  "chess": {
    "url": "https://www.chess.com/member/dragoshrug",
    "icon": "♟️",
    "title": "Шахматы",
    "description": "го партию",
    "order": 4,
    "visible": true
  },
  "donate": {
    "url": "https://mia-qr.bnm.md/1/m/BNM/AGR6202c52a33dd4771a72520326f441355",
    "icon": "🎸",
    "title": "Скинуть денег(молдовани)",
    "description": "на гитару",
    "order": 5,
    "visible": true
  }
};

export function safeHttps(value) {
  if (typeof value !== 'string' || value.length > 2048 ||
      !/^https:\/\/[a-z0-9.-]+(:[0-9]+)?([\/?#][^\s\u0000-\u001f\u007f\\]*)?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.href.length <= 2048 ? url.href : null;
  } catch {
    return null;
  }
}

export function sortedLinks(items = {}) {
  return Object.entries(items).sort(([leftId, left], [rightId, right]) =>
    left.order - right.order || leftId.localeCompare(rightId));
}

export function changeLinks(current, action) {
  const items = Object.fromEntries(sortedLinks(current?.items ?? (current ? {} : defaultLinks)));
  const ids = Object.keys(items);
  const index = ids.indexOf(action.id);
  if (action.type === 'add') {
    items[action.id] = action.link;
    ids.push(action.id);
  } else {
    if (index < 0) return;
    switch (action.type) {
      case 'edit':
        items[action.id] = { ...items[action.id], ...action.link };
        break;
      case 'visibility':
        items[action.id] = { ...items[action.id], visible: action.visible };
        break;
      case 'delete':
        delete items[action.id];
        ids.splice(index, 1);
        break;
      case 'move': {
        const next = index + action.direction;
        if (next < 0 || next >= ids.length) return;
        [ids[index], ids[next]] = [ids[next], ids[index]];
        break;
      }
    }
  }
  return {
    initialized: true,
    items: Object.fromEntries(ids.map((id, order) => [id, { ...items[id], order }]))
  };
}

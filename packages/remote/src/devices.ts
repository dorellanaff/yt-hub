// Registry of paired computers (one relay room each) kept in localStorage.
export interface PairedDevice {
  id: string; // relay room id ('local' for the legacy same-origin bridge)
  token: string;
  name: string;
}

const LIST_KEY = 'yt_hub_devices';

export function loadDevices(): PairedDevice[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LIST_KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((d): d is PairedDevice => Boolean(d && typeof d.id === 'string' && typeof d.token === 'string'));
  } catch {
    return [];
  }
}

function persist(list: PairedDevice[]): void {
  localStorage.setItem(LIST_KEY, JSON.stringify(list));
}

/** Adds the device, or refreshes its token while keeping the name the user chose. */
export function upsertDevice(id: string, token: string): PairedDevice {
  const list = loadDevices();
  const existing = list.find((d) => d.id === id);
  if (existing) {
    existing.token = token;
    persist(list);
    return existing;
  }
  const device: PairedDevice = { id, token, name: `Computadora ${list.length + 1}` };
  persist([...list, device]);
  return device;
}

export function removeDevice(id: string): void {
  persist(loadDevices().filter((d) => d.id !== id));
}

export function renameDevice(id: string, name: string): void {
  const clean = name.trim().slice(0, 28);
  if (!clean) return;
  persist(loadDevices().map((d) => (d.id === id ? { ...d, name: clean } : d)));
}

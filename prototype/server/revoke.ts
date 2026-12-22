import { z } from 'zod';
import { Access, database } from './access';
import { experiences, waypoint } from './experience';
import { readLocal } from './local';

const [, , placement, thread] = process.argv;
const spec = [...experiences, waypoint].find((s) => s.placement === placement);
if (!spec || !z.uuid().safeParse(thread).success) {
  throw new Error('Usage: npm run revoke:intelligence -- <placement> <thread UUID>');
}
const db = database(readLocal());
try {
  if (!new Access(db, spec).revoke(thread)) throw new Error('No active grant for that placement and thread.');
  console.info('Grant revoked. Provider history and outstanding realtime connections are not removed.');
} finally {
  db.close();
}

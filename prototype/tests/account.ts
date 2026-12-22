import { Access, database } from '../server/access';
import type { Experience } from '../server/experience';

export function account(spec: Experience) {
  const access = new Access(database(), spec);
  const cookie = access.login('')!;
  const { token } = access.exchange(access.mint(cookie)!)!;
  return access.session(token)!;
}

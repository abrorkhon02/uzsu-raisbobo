import { describeInvites } from '../helpers/inviteSpec';
import { MemoryStore } from '../helpers/memoryStore';

describeInvites(() => Promise.resolve(new MemoryStore()));

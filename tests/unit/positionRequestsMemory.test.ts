import { MemoryStore } from '../helpers/memoryStore';
import { describeRequestStore } from '../helpers/requestStoreSpec';

describeRequestStore(() => Promise.resolve(new MemoryStore()));

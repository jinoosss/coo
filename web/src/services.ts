import { config } from './config';
import { CooReader } from './lib/coo';
import { KeeperClient } from './lib/keeper';
import { RpcClient } from './lib/rpc';

export const rpc = new RpcClient(config.rpcUrl);
export const coo = new CooReader(rpc, config.realm);
export const keeper = new KeeperClient(config.keeperUrl);

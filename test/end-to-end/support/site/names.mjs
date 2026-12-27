// Loaded into the program under judgement: made-up names lead to this computer there too.
import dns from 'node:dns';

const { lookup } = dns;
dns.lookup = (name, ...more) => lookup(name.endsWith('.test') ? '127.0.0.1' : name, ...more);

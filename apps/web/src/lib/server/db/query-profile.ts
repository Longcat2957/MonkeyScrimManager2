import { hash } from 'node:crypto';
import { getTableName, isTable } from 'drizzle-orm';
import * as schema from './schema.ts';

const tables = new Set<string>();
for (const value of Object.values(schema)) {
    if (isTable(value)) tables.add(getTableName(value));
}

/** Drizzle의 SQL 템플릿만 받는다. 바인딩 값과 원문은 메트릭에 보관하지 않는다. */
export function queryProfile(sql?: string) {
    if (!sql) return { query_id: 'unknown', operation: 'other', relation: 'unknown' };
    // IN 목록과 일괄 삽입에서 항목 수에 따라 달라지는 매개변수 번호와 반복을 합친다.
    const shape = sql
        .replace(/'(?:''|[^'])*'|\$\d+|\b\d+(?:\.\d+)?\b/g, '?')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\bin *\( *\?(?: *, *\?)* *\)/gi, 'in (?)')
        .replace(/\bvalues (\((?:\?|default)(?:, *(?:\?|default))*\))(?:, *\1)+/gi, 'values $1');
    const operation =
        /^(select|insert|update|delete|with|begin|commit|rollback|savepoint|release)\b/i
            .exec(shape)?.[1]
            ?.toLowerCase() ?? 'other';
    // 첫 테이블은 탐색용 단서다. 별칭·임의 식별자는 그대로 내보내지 않는다.
    const table = /\b(?:from|into|update|join) +"?([a-z_][a-z_0-9]*)\b/i.exec(shape)?.[1];
    return {
        query_id: hash('sha256', shape, 'hex').slice(0, 12),
        operation,
        relation: table && tables.has(table) ? table : 'unknown'
    };
}

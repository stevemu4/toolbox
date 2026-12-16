const table = 'toolbox_stats_v1';
function checked({data,error}) {
  if (error) {
    const code = ['DATABASE_23505','23505'].includes(error.code) ? 'PRECONDITION_FAILED' : error.code;
    if (code !== 'PRECONDITION_FAILED') console.warn('stats_db', String(code).slice(0,40));
    throw Object.assign(Error('Database error'),{code});
  }
  return data;
}

// One request per store. Reuse photo counts and quota revisions returned by list.
export function pgStore(db, stage) {
  const values = new Map();
  return {
    async list({prefix, cursor, limit}) {
      if (!prefix.endsWith('/')) throw Error('prefix');
      const count = Math.min(256,limit);
      let query = db.from(table).select('k,v').eq('stage',stage)
        .gte('k',prefix).lt('k',prefix.slice(0,-1)+'0');
      if (cursor) query = query.gt('k',cursor);
      const rows = checked(await query.order('k',{ascending:true}).limit(count));
      for (const {k,v} of rows) values.set(k,v);
      return {blobs:rows.map(row=>({key:row.k})),cursor:rows.length===count?rows.at(-1).k:undefined};
    },
    async get(key) {
      if (values.has(key)) return values.get(key);
      const rows = checked(await db.from(table).select('v').eq('stage',stage).eq('k',key).limit(1));
      return rows[0]?.v ?? null;
    },
    async set(key, text, {onlyIfNew}) {
      if (!onlyIfNew) throw Error('Immutable storage');
      checked(await db.from(table).insert({stage,k:key,v:JSON.parse(text)}));
    }
  };
}

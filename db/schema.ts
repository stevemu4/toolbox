import {sqliteTable,text,integer,index} from 'drizzle-orm/sqlite-core';
export const instagramState=sqliteTable('instagram_state',{
  key:text('key').primaryKey(),
  jsonValue:text('json_value').notNull(),
  expiresAt:integer('expires_at').notNull(),
},table=>[index('instagram_state_expires').on(table.expiresAt)]);

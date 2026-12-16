const {test, expect} = require('@playwright/test');

test('concurrent edits are serialized across two real tabs', async({context, page})=>{
  const other = await context.newPage();
  await Promise.all([page.goto('/'),other.goto('/')]);
  const saved = await page.evaluate(async()=>{
    const {commitBatch,draft}=await import('/assets/batch-store.js');
    return commitBatch(draft('初始批次','photos',['https://www.instagram.com/p/First/']));
  });
  const result = await Promise.all([page,other].map((tab,i)=>tab.evaluate(async ([saved,i])=>{
    const {commitBatch}=await import('/assets/batch-store.js');
    try { return (await commitBatch({...saved,title:'版本 '+i})).revision; }
    catch(error) { return error.message; }
  },[saved,i])));
  expect(result).toContain(2);
  expect(result.find(v=>typeof v==='string')).toContain('另一页');
  await other.close();
});

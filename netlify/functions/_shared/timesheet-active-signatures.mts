// The same employee/month lock is used for signing, trash and restore.
export const activeSignature = "NOT EXISTS (SELECT 1 FROM admin_archive_trash t WHERE t.source='timesheet' AND t.document_id=s.id AND t.restored_at IS NULL)"
export async function withSignatureMonthLock<T>(pool:any,employeeUserId:string,month:string,operation:(client:any)=>Promise<T>):Promise<T>{
 const client=await pool.connect()
 try{
  await client.query('BEGIN')
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[employeeUserId,month])
  const result=await operation(client)
  await client.query('COMMIT')
  return result
 }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}
export async function hasActiveSignature(client:any,employeeUserId:string,month:string){
 const result=await client.query('SELECT 1 FROM timesheet_signatures s WHERE employee_user_id=$1 AND month_key=$2 AND '+activeSignature+' LIMIT 1',[employeeUserId,month])
 return result.rows.length>0
}

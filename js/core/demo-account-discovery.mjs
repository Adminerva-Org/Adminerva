// Discovery only: never use an alias match as school or credential authority.
export function demoMailbox(value){
  const mailbox=typeof value==="string"?value.trim().toLowerCase():"";
  return mailbox.length<=254&&/^[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com$/.test(mailbox)?mailbox:"";
}
export function matchesDemoMailbox(email,base){
  const mailbox=demoMailbox(base);
  if(!mailbox||typeof email!=="string")return false;
  const exact=email.toLowerCase();
  if(exact===mailbox)return true;
  const local=mailbox.slice(0,-10);
  return exact.startsWith(local+"+")&&exact.endsWith("@gmail.com")&&
    /^[a-z0-9._+\-]+$/i.test(exact.slice(local.length+1,-10));
}

// Apply to the existing hosted Code.gs in memory. Never commit the real recipient.
export function outageOnlyHost(source, helper) {
  const code = source.replaceAll('\r\n', '\n');
  const start = code.indexOf('    const changes=Object.keys(result.alerts)');
  const end = code.indexOf("    props.setProperty('production-last-poll'");
  const addresses = [...code.matchAll(/MailApp\.sendEmail\(('[^'\n]+'),/g)];
  if (start < 0 || end <= start || addresses.length !== 1
      || addresses[0].index < start || addresses[0].index >= end
      || !code.includes('pollLionLogMonitorDispatch(now,day,token,prev)')
      || code.includes('lionLogMenuNotice(')) throw Error('Unexpected monitor source');
  return code.slice(0, start)
    + '    props.setProperty(key,JSON.stringify(Object.assign(prev,result.alerts)));\n'
    + '    lionLogMenuNotice(props,now,day,' + addresses[0][1] + ');\n'
    + code.slice(end).trimEnd() + '\n\n' + helper.trim() + '\n';
}

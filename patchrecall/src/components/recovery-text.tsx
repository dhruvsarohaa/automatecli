import { timeoutSetting, timeoutSettingLocation } from "../../server/ui-routes";

/** Only a known application destination becomes a link; arbitrary error text stays text. */
export function RecoveryText({ message }: { message: string }) {
  const index = message.indexOf(timeoutSettingLocation);
  if (index < 0) return <>{message}</>;
  return <>{message.slice(0, index)}<a className="text-link" href={timeoutSetting.href}>{timeoutSettingLocation}</a>{message.slice(index + timeoutSettingLocation.length)}</>;
}

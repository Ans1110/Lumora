import { fileUrl } from "../lib/ipc";
import { useStore } from "../store";

export default function ImageView({ path }: { path: string }) {
  const v = useStore((s) => s.diskTick[path] ?? 0);
  return (
    <div className="img-wrap">
      <img src={`${fileUrl(path)}?v=${v}`} alt="" decoding="async" />
    </div>
  );
}

# Run on the host over ssh (`sh -s`), or right here: disk of the home folder,
# memory, load. KiB for sizes. Linux, or macOS. Numbers with a dot, whatever
# the language ssh brings.
LC_ALL=C
export LC_ALL
df -Pk "$HOME" | awk 'NR==2 { print "disk_total", $2; print "disk_free", $4 }'
echo "cpus $(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc)"
if [ -r /proc/meminfo ]; then
  awk '/^MemTotal:/ { print "mem_total", $2 } /^MemAvailable:/ { print "mem_available", $2 }' /proc/meminfo
  awk '{ print "load1", $1; print "load5", $2 }' /proc/loadavg
  awk '{ print "uptime", $1 }' /proc/uptime
else
  # macOS. Available as Activity Monitor counts it: what isn't app memory
  # (anonymous, less purgeable), wired or compressed.
  total=$(( $(sysctl -n hw.memsize) / 1024 ))
  echo "mem_total $total"
  vm_stat | awk -v total="$total" '
    /page size of/ { for (i = 1; i < NF; i++) if ($i == "of") page = $(i + 1) / 1024 }
    /^Anonymous pages:/ { anon = $NF }
    /^Pages purgeable:/ { purgeable = $NF }
    /^Pages wired down:/ { wired = $NF }
    /^Pages occupied by compressor:/ { compressed = $NF }
    END { used = (anon - purgeable + wired + compressed) * page; print "mem_available", (used < total ? int(total - used) : 0) }'
  sysctl -n vm.loadavg | awk '{ print "load1", $2; print "load5", $3 }'
  boot=$(sysctl -n kern.boottime | awk -F '[=,]' '{ print $2 + 0 }')
  echo "uptime $(( $(date +%s) - boot ))"
fi

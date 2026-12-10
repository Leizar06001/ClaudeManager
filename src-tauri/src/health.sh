# Run on the host over ssh (`sh -s`): disk of the home folder, memory, load.
# KiB for sizes.
df -Pk "$HOME" | awk 'NR==2 { print "disk_total", $2; print "disk_free", $4 }'
awk '/^MemTotal:/ { print "mem_total", $2 } /^MemAvailable:/ { print "mem_available", $2 }' /proc/meminfo
awk '{ print "load1", $1; print "load5", $2 }' /proc/loadavg
echo "cpus $(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc)"
awk '{ print "uptime", $1 }' /proc/uptime

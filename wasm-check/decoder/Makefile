V?=1.6.1
DIR=opus-$(V)
include $(DIR)/silk_sources.mk
include $(DIR)/celt_sources.mk
VAR?=base
OPT?=-Os
FLAGS=--target=wasm32-wasip1 --sysroot=$(CURDIR)/sys/usr -I$(DIR) -I$(DIR)/include -I$(DIR)/silk -I$(DIR)/celt -I$(DIR)/silk/float -I$(DIR)/silk/fixed -DOPUS_BUILD -DVAR_ARRAYS -DNDEBUG -DHAVE_LRINT -DHAVE_LRINTF $(OPT) -flto -mbulk-memory -fno-math-errno $(EXTRA)
FILES=src/opus.c src/opus_decoder.c src/extensions.c $(filter-out celt/celt_encoder.c,$(CELT_SOURCES)) $(filter-out silk/enc_API.c silk/NSQ% silk/encode% silk/init_encoder.c silk/control% silk/find% silk/process% silk/HP_variable% silk/NLSF_encode.c silk/VAD.c silk/quant_LTP% silk/stereo_LR_to_MS.c silk/VQ%,$(SILK_SOURCES))
OBJS=$(addprefix $(VAR)/,$(FILES:.c=.o)) $(VAR)/local.o
$(VAR).wasm: $(OBJS)
	clang $(FLAGS) -nostdlib -Wl,--no-entry,--strip-all,--allow-undefined,--export-memory,-z,stack-size=65536 -o $@ $^
$(VAR)/local.o: local.c
	@mkdir -p $(@D)
	@clang $(FLAGS) -c $< -o $@
$(VAR)/%.o: $(DIR)/%.c
	@mkdir -p $(@D)
	@clang $(FLAGS) -c $< -o $@

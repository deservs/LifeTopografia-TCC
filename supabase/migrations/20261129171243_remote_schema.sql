SET local check_function_bodies = off;

DROP TABLE "public"."permissões_auxiliar";

CREATE TABLE "public"."funcionario_autorizado" (
  "id"         uuid                     NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_by" uuid                     NOT NULL,
  CONSTRAINT "funcionario_autorizado_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."funcionario_autorizado"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."permissoes_auxiliar" (
  "visualizar_cadastro_users" boolean NOT NULL DEFAULT false,
  "revisar_matricula_ocr"     boolean NOT NULL DEFAULT false,
  "responder_chat"            boolean NOT NULL DEFAULT false,
  "editar_inativar_users"     boolean NOT NULL DEFAULT false,
  "acessar_baixar_arquivos"   boolean NOT NULL DEFAULT false,
  "criar_editar_faq"          boolean NOT NULL DEFAULT false,
  "auxiliar_id"               uuid    NOT NULL,
  "id"                        uuid    NOT NULL DEFAULT gen_random_uuid(),
  "target_user_id"            uuid,
  CONSTRAINT "permissões_auxiliar_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."permissoes_auxiliar"
  ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.handle_new_user()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
  AS $function$
DECLARE
  v_tipo_perfil text;
  v_status text;
  v_nome text;
  v_cnpj text;
  v_company_id uuid;
BEGIN
  -- Extrai os metadados enviados no signUp ou inviteUserByEmail
  v_nome := COALESCE(NEW.raw_user_meta_data->>'nome_ou_razao', '');
  v_cnpj := NULLIF(regexp_replace(COALESCE(NEW.raw_user_meta_data->>'cnpj', ''), '\D', '', 'g'), '');

  -- Identifica se é convite de membro (tem company_id), empresa (tem cnpj) ou pessoa física
  IF NEW.raw_user_meta_data->>'company_id' IS NOT NULL THEN
    v_tipo_perfil := 'MEMBRO_EMPRESA';
    v_status := 'PENDENTE';
    v_company_id := (NEW.raw_user_meta_data->>'company_id')::uuid;
  ELSIF v_cnpj IS NOT NULL THEN
    v_tipo_perfil := 'EMPRESA';
    v_status := 'ATIVO';
  ELSE
    v_tipo_perfil := 'PESSOA_FISICA';
    v_status := 'ATIVO';
  END IF;

  -- Cria o registro na tabela public.perfis
  INSERT INTO public.perfis (
    id,
    email,
    nome_ou_razao,
    tipo_perfil,
    cnpj,
    status
  )
  VALUES (
    NEW.id,
    LOWER(NEW.email),
    v_nome,
    v_tipo_perfil::tipo_perfil_enum,
    v_cnpj,
    v_status::status_perfil_enum
  );

  -- Se for um funcionário convidado por uma empresa, cria o vínculo em membros_empresa
  IF v_tipo_perfil = 'MEMBRO_EMPRESA' AND v_company_id IS NOT NULL THEN
    INSERT INTO public.membros_empresa (
      empresa_id,
      funcionario_id
    )
    VALUES (
      v_company_id,
      NEW.id
    );
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_anonimizar_perfil()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $function$BEGIN
  -- Se o status mudar para EXCLUIDO, os dados são anonimizados (caminho sem volta)
  IF NEW.status = 'EXCLUIDO' AND OLD.status != 'EXCLUIDO' THEN
    NEW.nome_ou_razao := 'Usuário Excluído';
    NEW.email := 'excluido_' || NEW.id || '@sistema.com';
    NEW.cnpj := NULL;
    NEW.foto_url := NULL;
    NEW.deleted_at := NOW();
  END IF;
  
  -- Se mudar para AFASTADO, a Trigger não faz nada com os dados.
  -- Eles ficam intactos na tabela para o Admin poder resgatar mudando para ATIVO depois.
  RETURN NEW; 
END;$function$;

CREATE OR REPLACE FUNCTION public.verify_user_password (
  user_id          uuid,
  current_password text
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public', 'auth', 'extensions'
  AS $function$
DECLARE
  stored_hash text;
BEGIN
  SELECT encrypted_password INTO stored_hash
  FROM auth.users
  WHERE id = user_id;

  IF stored_hash IS NULL THEN
    RETURN false;
  END IF;

  RETURN stored_hash = crypt(current_password, stored_hash);
END;
$function$;

ALTER TABLE "public"."funcionario_autorizado"
  ADD CONSTRAINT "funcionario_autorizado_created_by_fkey" FOREIGN KEY (created_by) REFERENCES public.perfis(id);

ALTER TABLE "public"."funcionario_autorizado"
  ADD CONSTRAINT "funcionario_autorizado_id_fkey" FOREIGN KEY (id) REFERENCES public.perfis(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "public"."permissoes_auxiliar"
  ADD CONSTRAINT "permissões_auxiliar_auxiliar_id_fkey" FOREIGN KEY (auxiliar_id) REFERENCES public.funcionario_autorizado(id);

ALTER TABLE "public"."permissoes_auxiliar"
  ADD CONSTRAINT "permissões_auxiliar_target_user_id_fkey" FOREIGN KEY (target_user_id) REFERENCES public.perfis(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX idx_permissoes_auxiliar_global_unique ON public.permissoes_auxiliar USING btree (auxiliar_id)
  WHERE (target_user_id IS NULL);

CREATE UNIQUE INDEX idx_permissoes_auxiliar_target_unique ON public.permissoes_auxiliar USING btree (auxiliar_id, target_user_id)
  WHERE (target_user_id IS NOT NULL);

CREATE POLICY "Apenas admin gerencia auxiliares" ON "public"."funcionario_autorizado"
  FOR ALL
  TO "authenticated"
  USING ((EXISTS ( SELECT 1
   FROM public.perfis p
  WHERE ((p.id = auth.uid()) AND (p.tipo_perfil = 'ADMIN'::public.tipo_perfil_enum)))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM public.perfis p
  WHERE ((p.id = auth.uid()) AND (p.tipo_perfil = 'ADMIN'::public.tipo_perfil_enum)))));

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."funcionario_autorizado" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."funcionario_autorizado" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."funcionario_autorizado" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."funcionario_autorizado" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."permissoes_auxiliar" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."permissoes_auxiliar" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."permissoes_auxiliar" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."permissoes_auxiliar" TO "service_role";


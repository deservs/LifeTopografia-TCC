SET local check_function_bodies = off;

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "authenticated";

REVOKE ALL ON TABLE "public"."funcionario_autorizado" FROM "anon";

REVOKE ALL ON TABLE "public"."permissoes_auxiliar" FROM "anon";

DROP POLICY "Criar nova conversa" ON "public"."conversas";

DROP POLICY "Enviar mensagem" ON "public"."mensagens";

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

CREATE POLICY "Criar nova conversa" ON "public"."conversas"
  FOR INSERT
  TO "authenticated"
  WITH CHECK (((remetente_id = auth.uid()) AND (destinatario_id IS DISTINCT FROM auth.uid())));

CREATE POLICY "Enviar mensagem" ON "public"."mensagens"
  FOR INSERT
  TO "authenticated"
  WITH CHECK (((remetente_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.conversas c
  WHERE ((c.id = mensagens.conversa_id) AND ((c.remetente_id = auth.uid()) OR (c.destinatario_id = auth.uid())))))));

REVOKE ALL ON TABLE "public"."arquivos_chat" FROM "anon";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."arquivos_chat" TO "anon";

REVOKE ALL ON TABLE "public"."arquivos_chat" FROM "authenticated";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."arquivos_chat" TO "authenticated";

REVOKE ALL ON TABLE "public"."avaliacoes" FROM "anon";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."avaliacoes" TO "anon";

REVOKE ALL ON TABLE "public"."avaliacoes" FROM "authenticated";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."avaliacoes" TO "authenticated";

REVOKE ALL ON TABLE "public"."codigo_acesso" FROM "anon";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."codigo_acesso" TO "anon";

REVOKE ALL ON TABLE "public"."codigo_acesso" FROM "authenticated";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."codigo_acesso" TO "authenticated";

REVOKE ALL ON TABLE "public"."conversas" FROM "anon";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."conversas" TO "anon";

REVOKE ALL ON TABLE "public"."conversas" FROM "authenticated";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."conversas" TO "authenticated";

REVOKE ALL ON TABLE "public"."funcionario_autorizado" FROM "authenticated";

GRANT SELECT ON TABLE "public"."funcionario_autorizado" TO "authenticated";

REVOKE ALL ON TABLE "public"."membros_empresa" FROM "anon";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."membros_empresa" TO "anon";

REVOKE ALL ON TABLE "public"."membros_empresa" FROM "authenticated";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."membros_empresa" TO "authenticated";

REVOKE ALL ON TABLE "public"."mensagens" FROM "anon";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."mensagens" TO "anon";

REVOKE ALL ON TABLE "public"."mensagens" FROM "authenticated";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."mensagens" TO "authenticated";

REVOKE ALL ON TABLE "public"."perfis" FROM "anon";

GRANT DELETE, INSERT, SELECT ON TABLE "public"."perfis" TO "anon";

REVOKE ALL ON TABLE "public"."perfis" FROM "authenticated";

REVOKE ALL ("email") ON TABLE "public"."perfis" FROM "authenticated";

GRANT UPDATE ("email") ON TABLE "public"."perfis" TO "authenticated";

REVOKE ALL ("foto_url") ON TABLE "public"."perfis" FROM "authenticated";

GRANT UPDATE ("foto_url") ON TABLE "public"."perfis" TO "authenticated";

REVOKE ALL ("nome_ou_razao") ON TABLE "public"."perfis" FROM "authenticated";

GRANT UPDATE ("nome_ou_razao") ON TABLE "public"."perfis" TO "authenticated";

GRANT DELETE, INSERT, SELECT ON TABLE "public"."perfis" TO "authenticated";

REVOKE ALL ON TABLE "public"."permissoes_auxiliar" FROM "authenticated";

GRANT SELECT ON TABLE "public"."permissoes_auxiliar" TO "authenticated";

REVOKE ALL ON TABLE "public"."servicos" FROM "anon";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."servicos" TO "anon";

REVOKE ALL ON TABLE "public"."servicos" FROM "authenticated";

GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."servicos" TO "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE, INSERT, MAINTAIN, SELECT, UPDATE ON TABLES TO "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE, INSERT, MAINTAIN, SELECT, UPDATE ON TABLES TO "authenticated";

